import type { EventService } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import type { AgentCollectionTelemetryService } from '../agent-collection-telemetry.service';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentMessageSteeringService } from '../agent-message-steering.service';
import {
	PromptCacheParamsError,
	type Agent as RuntimeAgent,
	type ExecutionOptions,
	type RunOptions,
	type SerializableAgentState,
	type StreamChunk,
} from '@n8n/agents';
import type {
	AgentJsonConfig,
	AgentModelGuardrailConfig,
	AgentToolGuardrailConfig,
} from '@n8n/api-types';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { AiConfig } from '@n8n/config';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { AgentCheckpoint } from '../entities/agent-checkpoint.entity';
import type { AgentExecution } from '../entities/agent-execution.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentCheckpointRepository } from '../repositories/agent-checkpoint.repository';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import type { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { JSONSchema7 } from 'json-schema';
import { OperationalError, UserError } from '@n8n/errors';
import { createRunExecutionData, jsonParse } from 'n8n-workflow';
import { getModelCallContext, type ModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { ExecuteAgentWorkflowContext, IRunExecutionData } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AgentUsageTelemetryService } from '../agent-usage-telemetry.service';
import type { AgentsSettingsService } from '../agents-settings.service';
import { SkillRuntimeService, SkillService } from '@n8n/backend-module-skills';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { ExecutionLevelTracer } from '@/modules/otel/execution-level-tracer';

import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentMessageQueueService } from '../agent-message-queue.service';
import type { AgentChatExecutionService } from '../agent-chat-execution.service';
import type { AgentRunTracingService } from '../agent-run-tracing.service';
import type {
	AgentRuntimeInstrumentation,
	PrepareWorkflowAgentForEval,
} from '../evaluation/agent-evaluation.contracts';
import type { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { AgentTurnExecutionService } from '../agent-turn-execution.service';
import type { AgentToolApprovalService } from '../agent-tool-approval.service';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../agent-sandbox-principal';
import { AgentBudgetAlertService } from '../agent-budget-alert.service';
import { AgentSpendLedger } from '../budget-guardrail';
import * as toolGuardrails from '../tool-guardrails';
import { AgentWorkflowExecutionService } from '../agent-workflow-execution.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type { NodeToolAiGatewayService } from '../json-config/node-tool-ai-gateway.service';
import type { AgentRepository } from '../repositories/agent.repository';
import type { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { IntegrationMessageContext } from '../integrations/integration-tool-types';
import type { ToolRegistry } from '../tool-registry';
import type { WorkflowAgentStreamObserver } from '../workflow-agent-stream';
import { createAgentSkillRefsService } from './test-utils/stored-agent-config';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';
import type { AgentClusterService } from '../agent-cluster.service';
import { AgentTurnTimeoutError } from '../agent-turn-timeout.error';
import type { AgentMainMemory } from '../queue/agent-main-memory.service';
import { AgentQueueMetrics } from '../queue/agent-queue-metrics';
import { AgentTurnGate } from '../queue/agent-turn-gate.service';
import { MAX_TURN_DEPTH, runDetached } from '../queue/agent-turn-nesting';

function makeGate(mainMaxTurns = 20): AgentTurnGate {
	return new AgentTurnGate(mock<AgentsConfig>({ mainMaxTurns }), new AgentQueueMetrics(), {
		isHigh: () => false,
	} as AgentMainMemory);
}

const aiConfigMock = mock<AiConfig>();

const agentId = 'agent-1';
const projectId = 'project-1';
const userId = 'user-1';

const schema: AgentJsonConfig = {
	name: 'Support Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help users',
};

function makeAgent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
	return {
		id: agentId,
		name: 'Support Agent',
		projectId,
		schema,
		activeVersionId: 'published-version',
		activeVersion: { schema, tools: {}, skills: {}, publishedById: userId },
		tools: {},
		skills: {},
		...overrides,
	} as unknown as ProjectAgent;
}

function makeReadableStream(chunks: StreamChunk[]): ReadableStream<StreamChunk> {
	return new ReadableStream<StreamChunk>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			controller.close();
		},
	});
}

function makeFailingStream(error: Error): ReadableStream<StreamChunk> {
	const chunks: StreamChunk[] = [
		{ type: 'text-start', id: 'text-1' },
		{ type: 'text-delta', id: 'text-1', delta: 'partial answer' },
	];
	let index = 0;

	return new ReadableStream<StreamChunk>({
		pull(controller) {
			const chunk = chunks[index++];
			if (chunk) {
				controller.enqueue(chunk);
				return;
			}

			controller.error(error);
		},
	});
}

function makeRuntime(chunks: StreamChunk[] = [{ type: 'finish', finishReason: 'stop' }]) {
	return {
		agent: {
			name: 'Runtime Agent',
			stream: vi
				.fn()
				.mockResolvedValue({ runId: 'runtime-run-1', stream: makeReadableStream(chunks) }),
			resume: vi
				.fn()
				.mockResolvedValue({ runId: 'runtime-run-1', stream: makeReadableStream(chunks) }),
			structuredOutput: vi.fn(),
			close: vi.fn().mockResolvedValue(undefined),
		} as unknown as RuntimeAgent & {
			stream: Mock;
			resume: Mock;
			structuredOutput: Mock;
			close: Mock;
		},
		toolRegistry: mock<ToolRegistry>(),
		mcpServerAttributions: new Map<string, string>(),
		projectId,
		agentId,
		telemetryConfiguration: {
			model: schema.model,
			channels: [],
			tool_types: [],
			tool_count: 0,
			num_skills: 0,
			memory_type: 'none' as const,
		},
	};
}

function makeService(
	options: {
		humanReviewEnabled?: boolean;
		checkpointStorage?: N8NCheckpointStorage;
		gate?: AgentTurnGate;
	} = {},
) {
	const skillRefs = createAgentSkillRefsService();
	const settingsService = mock<AgentsSettingsService>();
	const agentRepository = mock<AgentRepository>();
	const executionService = mock<AgentExecutionService>();
	executionService.getAbortSignal.mockReturnValue(new AbortController().signal);
	const telemetry = mock<AgentUsageTelemetryService>();
	const knowledgeUsageTracker = mock<AgentKnowledgeUsageTracker>();
	const credentialsService = mock<CredentialsService>();
	const reconstructionService = mock<AgentRuntimeReconstructionService>();
	const agentRunTracingService = mock<AgentRunTracingService>();
	const executionLevelTracer = mock<ExecutionLevelTracer>();
	const nodeToolAiGatewayService = mock<NodeToolAiGatewayService>();
	const integrationMessageContextService = mock<IntegrationMessageContextService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const runtimeCheckpointStorage = options.checkpointStorage ?? checkpointStorage;
	const backgroundJobs = mock<AgentBackgroundJobRepository>();
	const collectionTelemetry = mock<AgentCollectionTelemetryService>();
	collectionTelemetry.countCollections.mockResolvedValue(undefined);
	integrationMessageContextService.getLatest.mockResolvedValue(null);

	executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
		executionId: 'execution-1',
		startedAt,
		inputMessageIds: ['message-1'],
	}));
	executionService.finalizeExecution.mockResolvedValue('execution-1');
	agentRunTracingService.build.mockResolvedValue(undefined);
	executionLevelTracer.getActiveContext.mockReturnValue(undefined);
	// The inline path lists project credentials to pass owned types into the
	// gateway reconcile — default to none so unrelated tests don't need to.
	credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
	credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);

	const logger = mockLogger();
	const service = new AgentWorkflowExecutionService(
		logger,
		agentRepository,
		new AgentTurnExecutionService(
			mockLogger(),
			executionService,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			knowledgeUsageTracker,
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		),
		telemetry,
		credentialsService,
		reconstructionService,
		agentRunTracingService,
		executionLevelTracer,
		nodeToolAiGatewayService,
		aiConfigMock,
		integrationMessageContextService,
		settingsService,
		skillRefs,
		runtimeCheckpointStorage,
		backgroundJobs,
		mock<AgentsConfig>({ humanReviewEnabled: options.humanReviewEnabled ?? true }),
		collectionTelemetry,
		mock<AgentClusterService>({ isWorker: false }),
		options.gate ?? makeGate(),
	);

	return {
		service,
		checkpointStorage,
		backgroundJobs,
		skillRefs,
		settingsService,
		agentRepository,
		executionService,
		telemetry,
		knowledgeUsageTracker,
		reconstructionService,
		agentRunTracingService,
		executionLevelTracer,
		nodeToolAiGatewayService,
		integrationMessageContextService,
		collectionTelemetry,
		logger,
	};
}

describe('workflow approval continuation', () => {
	it('restores a suspended run from its snapshot and consumes the result after completion', async () => {
		const { service, agentRepository, reconstructionService, checkpointStorage, backgroundJobs } =
			makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		const first = makeRuntime([
			{
				type: 'tool-call-suspended',
				runId: 'runtime-run-1',
				toolCallId: 'approval',
				toolName: 'write',
			},
		]);
		Object.assign(first.agent, { tool: vi.fn(), declaredTools: [] });
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(first);
		checkpointStorage.load.mockResolvedValue({
			status: 'suspended',
			persistence: { threadId: 'thread-1', resourceId: 'thread-1' },
			messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
			pendingToolCalls: {
				approval: {
					toolCallId: 'approval',
					toolName: 'write',
					input: {},
					suspended: true,
					runId: 'runtime-run-1',
					suspendPayload: {},
					resumeSchema: { type: 'object' },
					continuation: {
						__agentDecisionWorkflow: true,
						executionId: 'decision-execution',
						definitionHash: 'definition',
					},
				},
			},
		});
		const context: ExecuteAgentWorkflowContext = {
			workflowId: 'parent-workflow',
			workflowName: 'Caller',
			callingNodeName: 'Message an Agent',
			callingNodeId: 'node',
			inputData: [],
			inputDataScope: 'item',
			nodes: [],
			runExecutionData: createRunExecutionData({ resultData: { runData: {} } }),
			supportsSuspension: true,
		};
		const waiting = await service.executeForWorkflow(
			agentId,
			'hello',
			'parent-execution',
			'thread-1',
			projectId,
			userId,
			true,
			undefined,
			context,
		);
		expect(waiting.waiting).toMatchObject({
			runId: 'runtime-run-1',
			executionIds: ['decision-execution'],
		});
		expect(JSON.stringify(waiting)).not.toContain('snapshot');
		expect(JSON.stringify(waiting)).not.toContain(schema.instructions);
		expect(checkpointStorage.save).toHaveBeenCalledWith(
			'runtime-run-1',
			expect.objectContaining({
				persistence: expect.objectContaining({
					hostMetadata: expect.objectContaining({ workflowAgentSnapshot: expect.any(String) }),
				}),
			}),
			agentId,
		);
		expect(backgroundJobs.consumeApprovalJob).not.toHaveBeenCalled();
		expect(first.agent.stream).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				persistence: expect.objectContaining({
					hostMetadata: expect.objectContaining({
						workflowCaller: JSON.stringify({
							executionId: 'parent-execution',
							workflowId: 'parent-workflow',
						}),
					}),
				}),
			}),
		);
		const restored = makeRuntime([
			{ type: 'finish', finishReason: 'stop', structuredOutput: { approvedWorkDone: true } },
		]);
		Object.assign(restored.agent, { tool: vi.fn(), declaredTools: [] });
		reconstructionService.reconstructFromResolvedSource.mockResolvedValue(restored);
		const result = await service.executeForWorkflow(
			agentId,
			'hello',
			'parent-execution',
			'thread-1',
			projectId,
			userId,
			true,
			undefined,
			{ ...context, continuation: waiting.waiting },
		);
		expect(restored.agent.stream).not.toHaveBeenCalled();
		expect(restored.agent.resume).toHaveBeenCalledWith(
			'stream',
			{ type: 'workflow_finished' },
			expect.objectContaining({ runId: 'runtime-run-1', toolCallId: 'approval' }),
		);
		expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining(schema),
				supportsHitl: true,
				allowBackgroundTasks: false,
			}),
		);
		expect(result.waiting).toBeUndefined();
		expect(result.structuredOutput).toEqual({ approvedWorkDone: true });
		expect(backgroundJobs.consumeApprovalJob).toHaveBeenCalledWith('decision-execution', {});
	});
});

function makeV4Context(): ExecuteAgentWorkflowContext {
	return {
		workflowId: 'parent-workflow',
		workflowName: 'Caller',
		callingNodeName: 'Message an Agent',
		callingNodeId: 'node',
		inputData: [],
		inputDataScope: 'item',
		nodes: [],
		runExecutionData: createRunExecutionData({ resultData: { runData: {} } }),
		supportsSuspension: true,
	};
}

describe('workflow approval suspension', () => {
	/**
	 * Real checkpoint storage over mocked repositories. The execution row stays
	 * `running` until the execution service finalizes it, like in the database.
	 */
	function makeCheckpointStorage() {
		const execution = { id: 'execution-1', threadId: 'thread-1', status: 'running' };
		const suspended: SerializableAgentState = {
			status: 'suspended',
			persistence: {
				threadId: 'thread-1',
				resourceId: 'thread-1',
				hostMetadata: { n8nExecutionId: 'execution-1' },
			},
			messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
			pendingToolCalls: {
				approval: {
					toolCallId: 'approval',
					toolName: 'write',
					input: {},
					suspended: true,
					runId: 'runtime-run-1',
					suspendPayload: {},
					resumeSchema: { type: 'object' },
					continuation: {
						__agentDecisionWorkflow: true,
						executionId: 'decision-execution',
						definitionHash: 'definition',
					},
				},
			},
		} as unknown as SerializableAgentState;
		const row = {
			runId: 'runtime-run-1',
			agentId,
			threadId: 'thread-1',
			state: JSON.stringify(suspended),
			expired: false,
			updatedAt: new Date(),
		} as AgentCheckpoint;
		const checkpointRepository = mock<AgentCheckpointRepository>();
		checkpointRepository.findByRunIdAndAgentId.mockResolvedValue(row);
		checkpointRepository.findByRunId.mockResolvedValue(row);
		checkpointRepository.create.mockImplementation((entity) => entity as AgentCheckpoint);
		const executionRepository = mock<AgentExecutionRepository>();
		executionRepository.findExecution.mockImplementation(
			async () => ({ ...execution }) as AgentExecution,
		);
		const threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.lockById.mockResolvedValue(mock<AgentExecutionThread>());
		const queueRepository = mock<AgentMessageQueueRepository>();
		queueRepository.findActive.mockResolvedValue(null);
		const txRunner = mock<TransactionRunner>();
		txRunner.run.mockImplementation(
			async (ctx: OperationContext, fn: (ctx: OperationContext) => Promise<unknown>) =>
				await fn(ctx),
		);
		const storage = new N8NCheckpointStorage(
			checkpointRepository,
			mockLogger(),
			mock<AgentsConfig>({ checkpointTtlSeconds: 3600 }),
			txRunner,
			executionRepository,
			threadRepository,
			queueRepository,
		);
		return { storage, execution, checkpointRepository };
	}

	function suspendingRuntime() {
		const runtime = makeRuntime([
			{
				type: 'tool-call-suspended',
				runId: 'runtime-run-1',
				toolCallId: 'approval',
				toolName: 'write',
			},
		]);
		Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });
		return runtime;
	}

	async function runSuspendingWorkflow(options: { failSave?: boolean } = {}) {
		const { storage, execution, checkpointRepository } = makeCheckpointStorage();
		const { service, agentRepository, reconstructionService, executionService } = makeService({
			checkpointStorage: storage,
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(suspendingRuntime());
		const order: string[] = [];
		checkpointRepository.saveCheckpoint.mockImplementation(async () => {
			order.push(`save:${execution.status}`);
			if (options.failSave) throw new Error('write failed');
		});
		executionService.finalizeExecution.mockImplementation(async () => {
			order.push('finalize');
			execution.status = 'success';
			return 'execution-1';
		});
		const run = service.executeForWorkflow(
			agentId,
			'hello',
			'parent-execution',
			'thread-1',
			projectId,
			userId,
			true,
			undefined,
			makeV4Context(),
		);
		return { run, order, executionService, checkpointRepository };
	}

	it('stores the run snapshot while the execution is still running', async () => {
		const { run, order, checkpointRepository } = await runSuspendingWorkflow();

		const result = await run;

		expect(result.waiting).toEqual({
			runId: 'runtime-run-1',
			executionIds: ['decision-execution'],
		});
		expect(order).toEqual(['save:running', 'finalize']);
		const [saved] = checkpointRepository.saveCheckpoint.mock.calls[0];
		expect(jsonParse(saved.state ?? '{}')).toMatchObject({
			persistence: { hostMetadata: { workflowAgentSnapshot: expect.any(String) } },
		});
	});

	it('finalizes the execution as failed when the snapshot cannot be stored', async () => {
		const { run, order, executionService } = await runSuspendingWorkflow({ failSave: true });

		await expect(run).rejects.toThrow('write failed');

		expect(order).toEqual(['save:running', 'finalize']);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({ error: expect.stringContaining('write failed') }),
			}),
		);
	});

	it('rejects a new run when human review is disabled', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService({
			humanReviewEnabled: false,
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

		const run = service.executeForWorkflow(
			agentId,
			'hello',
			'parent-execution',
			'thread-1',
			projectId,
			userId,
			true,
			undefined,
			makeV4Context(),
		);

		await expect(run).rejects.toThrow(UserError);
		await expect(run).rejects.toThrow(
			'Message an Agent version 4 requires human review to be enabled',
		);
		expect(reconstructionService.reconstructFromAgentEntity).not.toHaveBeenCalled();
		expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
	});
});

describe('AgentWorkflowExecutionService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		Container.reset();
	});

	it.each(['stored', 'inline'] as const)(
		'rejects disabled %s workflow runs before reconstruction',
		async (source) => {
			const { service, settingsService, agentRepository, reconstructionService, executionService } =
				makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockRejectedValue(
				new Error('runtime setup failed'),
			);
			reconstructionService.reconstructFromResolvedSource.mockRejectedValue(
				new Error('runtime setup failed'),
			);
			settingsService.assertEnabled.mockRejectedValue(new UserError('Agents are disabled'));

			const run =
				source === 'stored'
					? service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId)
					: service.executeInlineForWorkflow(
							{ config: { ...schema, credential: 'cred-1' } },
							'hello',
							'execution-1',
							'thread-1',
							projectId,
						);

			await expect(run).rejects.toThrow('Agents are disabled');
			expect(reconstructionService.reconstructFromAgentEntity).not.toHaveBeenCalled();
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
			expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
		},
	);

	it('stops a workflow run at the turn time limit and fails the node', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		const execution = new AbortController();
		executionService.getAbortSignal.mockReturnValue(execution.signal);
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'cancelled' }]);
		let runSignal: AbortSignal | undefined;
		runtime.agent.stream.mockImplementation(
			async (_input, options: { abortSignal?: AbortSignal }) => {
				runSignal = options.abortSignal;
				execution.abort(new AgentTurnTimeoutError(5));
				return {
					runId: 'runtime-run-1',
					stream: makeReadableStream([{ type: 'finish', finishReason: 'cancelled' }]),
				};
			},
		);
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await expect(
			service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId),
		).rejects.toThrow('limit of 5 seconds');

		expect(runSignal).toBe(execution.signal);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({ finishReason: 'cancelled', error: null }),
			}),
		);
	});

	it('keeps the result of a workflow run that finished before the time limit fired', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		const execution = new AbortController();
		executionService.getAbortSignal.mockReturnValue(execution.signal);
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		const runtime = makeRuntime();
		const chunks: StreamChunk[] = [
			{ type: 'text-delta', id: 'text-1', delta: 'Done' },
			{ type: 'finish', finishReason: 'stop' },
		];
		runtime.agent.stream.mockResolvedValue({
			runId: 'runtime-run-1',
			// The limit fires after the finish chunk, while the stream closes.
			stream: new ReadableStream<StreamChunk>({
				start(controller) {
					for (const chunk of chunks) controller.enqueue(chunk);
				},
				pull(controller) {
					execution.abort(new AgentTurnTimeoutError(5));
					controller.close();
				},
			}),
		});
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		const result = await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
		);

		expect(execution.signal.aborted).toBe(true);
		expect(result.response).toBe('Done');
		expect(result.finishReason).toBe('stop');
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({ record: expect.objectContaining({ finishReason: 'stop' }) }),
		);
	});

	it('records the collection count in the run telemetry of a stored agent', async () => {
		const {
			service,
			agentRepository,
			reconstructionService,
			executionService,
			collectionTelemetry,
		} = makeService();
		collectionTelemetry.countCollections.mockResolvedValue(2);
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(
			makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
		);

		await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
			userId,
		);

		expect(collectionTelemetry.countCollections).toHaveBeenCalledWith(agentId, projectId);
		expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				telemetry: expect.objectContaining({
					configuration: expect.objectContaining({ collection_count: 2 }),
				}),
			}),
			expect.any(Date),
		);
	});

	it('executes workflow runs with thread-scoped persistence and tool-call output', async () => {
		const {
			service,
			agentRepository,
			reconstructionService,
			executionService,
			telemetry,
			agentRunTracingService,
			integrationMessageContextService,
		} = makeService();
		const messageContext: IntegrationMessageContext = {
			integrationConnectionId: 'slack:credential-1',
			platform: 'slack',
			target: { type: 'thread', threadId: 'slack:channel-1:message-1' },
			interactingUserId: 'platform-user-1',
			updatedAt: '2026-01-01T00:00:00.000Z',
		};
		integrationMessageContextService.getLatest.mockResolvedValue(messageContext);
		const runtime = makeRuntime([
			{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: { id: 1 } },
			{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'lookup', output: { ok: true } },
			{ type: 'finish', finishReason: 'stop', structuredOutput: { answer: 'done' } },
		]);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'agent-execution-1',
			startedAt,
			inputMessageIds: ['message-1'],
		}));
		executionService.finalizeExecution.mockResolvedValue('agent-execution-1');

		const result = await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
			userId,
		);

		expect(reconstructionService.reconstructFromAgentEntity.mock.calls[0][8]).toEqual({
			supportsHitl: false,
			allowPlanTools: false,
			allowBackgroundTasks: false,
		});
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
			expect.objectContaining({
				// resourceId is the memory store's read scope: it must be stable
				// across executions (NOT the execution id) or a reused session id
				// would never see its prior messages.
				persistence: {
					resourceId: 'thread-1',
					threadId: 'thread-1',
					hostMetadata: {
						n8nIntegrationMessageContext: messageContext,
						n8nExecutionId: 'agent-execution-1',
					},
				},
			}),
		);
		expect(integrationMessageContextService.getLatest).toHaveBeenCalledExactlyOnceWith('thread-1');
		expect(result).toEqual(
			expect.objectContaining({
				response: '',
				structuredOutput: { answer: 'done' },
				toolCalls: [{ toolName: 'lookup', input: { id: 1 }, result: { ok: true } }],
			}),
		);

		const streamOptions = runtime.agent.stream.mock.calls[0][1] as {
			executionCounter: { incrementMessageCount: () => void };
		};
		streamOptions.executionCounter.incrementMessageCount();
		expect(telemetry.trackAgentExecution).toHaveBeenCalledWith({
			agent_id: agentId,
			user_id: userId,
			run_type: 'production',
			source: 'workflow',
			message_count: 1,
		});
		expect(executionService.recordTimelineSnapshot).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId,
				agentId,
				threadId: 'thread-1',
				executionId: 'agent-execution-1',
			}),
		);
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'agent-execution-1',
			expect.objectContaining({
				telemetry: expect.objectContaining({
					runType: 'production',
					configuration: expect.objectContaining({
						model: 'anthropic/claude-sonnet-5-5',
					}),
				}),
			}),
		);
		const startedAt = executionService.startExecutionRecording.mock.calls[0][1];
		const finalizedRecord = executionService.finalizeExecution.mock.calls[0][1].record;
		expect(startedAt.getTime()).toBe(finalizedRecord.startTime);
		expect(agentRunTracingService.build).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId,
				projectId,
				threadId: 'thread-1',
				userId,
				source: 'workflow',
				executionId: 'execution-1',
			}),
		);
	});

	it('sends the knowledge use of the workflow run when it ends', async () => {
		const { service, agentRepository, reconstructionService, knowledgeUsageTracker } =
			makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(
			makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
		);

		await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
			userId,
		);

		expect(knowledgeUsageTracker.sendRunUsage).toHaveBeenCalledTimes(1);
		expect(knowledgeUsageTracker.sendRunUsage).toHaveBeenCalledWith(
			'runtime-run-1',
			expect.objectContaining({ agentId }),
		);
	});

	it.each([
		{ useDraftVersion: false, mode: 'integrated' },
		{ useDraftVersion: true, mode: 'manual' },
	])(
		'runs workflow tools as $mode executions when useDraftVersion is $useDraftVersion',
		async ({ useDraftVersion, mode }) => {
			const { service, agentRepository, reconstructionService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			await service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'wf:workflow-1:execution-1-0',
				projectId,
				undefined,
				useDraftVersion,
			);

			expect(reconstructionService.reconstructFromAgentEntity.mock.calls[0][6]).toBe(mode);
		},
	);

	it('uses the execution-scoped workspace principal', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = makeRuntime();
		const principalHash = hashAgentSandboxPrincipal({
			type: 'workflow-execution',
			workflowId: 'workflow-1',
			executionId: 'execution-1',
		});
		const sandboxScope = { principalHash };
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'wf:workflow-1:execution-1-0',
			projectId,
			undefined,
			undefined,
			undefined,
			undefined,
			sandboxScope,
		);

		expect(reconstructionService.reconstructFromAgentEntity.mock.calls[0][7]).toBe(principalHash);
		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
			expect.objectContaining({
				persistence: expect.objectContaining({
					hostMetadata: {
						...encodeAgentSandboxHostMetadata({ projectId, principalHash }),
						n8nIntegrationMessageContext: null,
						n8nExecutionId: 'execution-1',
					},
				}),
			}),
		);
	});

	it.each(['stream', 'context'] as const)('records workflow %s setup failures', async (step) => {
		const {
			service,
			agentRepository,
			reconstructionService,
			executionService,
			integrationMessageContextService,
		} = makeService();
		const runtime = makeRuntime();
		const principalHash = hashAgentSandboxPrincipal({
			type: 'workflow-execution',
			workflowId: 'workflow-1',
			executionId: 'execution-1',
		});
		const error = new Error(`${step} setup failed`);
		if (step === 'stream') runtime.agent.stream.mockRejectedValue(error);
		else integrationMessageContextService.getLatest.mockRejectedValue(error);
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		executionService.startExecutionRecording.mockImplementation(async (_params, startedAt) => ({
			executionId: 'fallback-execution-1',
			startedAt,
			inputMessageIds: ['message-1'],
		}));

		await expect(
			service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				undefined,
				{ principalHash },
			),
		).rejects.toThrow(error.message);

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'fallback-execution-1',
			expect.objectContaining({
				record: expect.objectContaining({ error: error.message, finishReason: 'error' }),
			}),
		);
	});

	it.each(['startExecutionRecording', 'finalizeExecution'] as const)(
		'reports required persistence failures from %s',
		async (recordingOperation) => {
			const { service, agentRepository, reconstructionService, executionService } = makeService();
			const runtime = makeRuntime([
				{ type: 'text-delta', id: 'text-1', delta: 'answer' },
				{ type: 'finish', finishReason: 'stop' },
			]);
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			const cause = new Error('recording unavailable');
			executionService[recordingOperation].mockRejectedValue(cause);
			const creationFailed = recordingOperation === 'startExecutionRecording';

			await expect(
				service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId),
			).rejects.toMatchObject({
				phase: creationFailed ? 'create' : 'finalize',
				executionStarted: !creationFailed,
				cause,
				...(!creationFailed ? { executionId: 'execution-1' } : {}),
			});
			expect(executionService.startExecutionRecording).toHaveBeenCalledOnce();
			if (creationFailed) {
				expect(runtime.agent.stream).not.toHaveBeenCalled();
				expect(executionService.finalizeExecution).not.toHaveBeenCalled();
			}
		},
	);

	it('records a workflow initialization failure without invoking the SDK', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockRejectedValue(
			new Error('runtime setup failed'),
		);

		await expect(
			service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId),
		).rejects.toThrow('runtime setup failed');

		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({
					error: 'Failed to compile agent: runtime setup failed',
					finishReason: 'error',
				}),
			}),
		);
	});

	it.each(['successful', 'unsuccessful'])(
		'keeps existing-session intent through agent lookup when compilation is %s',
		async (compilation) => {
			const { service, agentRepository, reconstructionService, executionService } = makeService();
			const lookupStarted = createDeferredPromise();
			const agentLookup = createDeferredPromise<ProjectAgent>();
			const runtime = makeRuntime();
			const cause = new UserError('Session not found');
			executionService.getSessionMode.mockResolvedValue('existing');
			agentRepository.findByIdAndProjectId.mockImplementation(async () => {
				lookupStarted.resolve();
				return await agentLookup.promise;
			});
			executionService.startExecutionRecording.mockImplementation(async ({ sessionMode }) => {
				if (sessionMode === 'existing') throw cause;
				return {
					executionId: 'execution-1',
					startedAt: new Date(),
					inputMessageIds: ['message-1'],
				};
			});
			if (compilation === 'successful') {
				reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			} else {
				reconstructionService.reconstructFromAgentEntity.mockRejectedValue(
					new Error('runtime setup failed'),
				);
			}

			const execution = service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);
			await lookupStarted.promise;
			// Deletion finishes while the agent lookup is pending.
			executionService.getSessionMode.mockResolvedValue('new');
			agentLookup.resolve(makeAgent());

			await expect(execution).rejects.toMatchObject({ phase: 'create', cause });
			expect(runtime.agent.stream).not.toHaveBeenCalled();
			expect(executionService.finalizeExecution).not.toHaveBeenCalled();
		},
	);

	it('records a null input for a tool-result with no matching tool-call', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = makeRuntime([
			{ type: 'tool-result', toolCallId: 'tc-orphan', toolName: 'lookup', output: { ok: true } },
			{ type: 'finish', finishReason: 'stop' },
		]);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		const result = await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
		);

		expect(result.toolCalls).toEqual([{ toolName: 'lookup', input: null, result: { ok: true } }]);
	});

	it('emails the saved agent when a workflow run crosses the monthly alert', async () => {
		const spendLedger = mock<AgentSpendLedger>();
		spendLedger.read.mockResolvedValue(0);
		spendLedger.add.mockImplementation(async (_callId, entries) =>
			entries.map((entry) => ({ key: entry.key, totalUsd: entry.usd, previousUsd: 0 })),
		);
		const budgetAlert = mock<AgentBudgetAlertService>();
		Container.set(AgentSpendLedger, spendLedger);
		Container.set(AgentBudgetAlertService, budgetAlert);

		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = {
			...makeRuntime(),
			budget: { enabled: true as const, monthlyBudgetUsd: 20, alertThresholdPercent: 80 },
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const options = runtime.agent.stream.mock.calls[0]?.[1] as RunOptions & ExecutionOptions;
		const hook = options.guardrails?.hooks[0];
		if (!hook?.after) throw new Error('Expected a budget guardrail hook');
		await hook.after(
			{ callId: 'call-1', model: 'anthropic/claude-sonnet-5-5', source: 'turn', input: '' },
			{ promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 17 },
		);

		expect(budgetAlert.notifyMonthlyThreshold).toHaveBeenCalledOnce();
		expect(budgetAlert.notifyMonthlyThreshold).toHaveBeenCalledWith({
			agentId,
			alertThresholdPercent: 80,
		});
	});

	it('stores the generated title on the thread list while the run is live', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const options = runtime.agent.stream.mock.calls[0]?.[1] as RunOptions & ExecutionOptions;
		await options.onThreadTitle?.({ threadId: 'thread-1', title: 'Rain alert', emoji: '🌧️' });
		expect(executionService.applyGeneratedTitle).toHaveBeenCalledWith(
			expect.objectContaining({ projectId, agentId, threadId: 'thread-1' }),
			'Rain alert',
			'🌧️',
		);
	});

	it('enforces the configured tool guardrails on a workflow-invoked run', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = {
			...makeRuntime(),
			toolGuardrails: [
				{
					kind: 'keywords',
					id: 'block_secrets',
					stage: 'before',
					keywords: ['secret'],
				} satisfies AgentToolGuardrailConfig,
			],
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const options = runtime.agent.stream.mock.calls[0]?.[1] as RunOptions & ExecutionOptions;
		const hook = options.guardrails?.hooks.find((candidate) => candidate.beforeTool !== undefined);
		if (!hook?.beforeTool) throw new Error('Expected a tool-guardrail hook on the run options');
		const decision = await hook.beforeTool({
			toolCallId: 'tc-1',
			toolName: 'lookup',
			input: 'share the secret now',
			runId: 'run-1',
		});
		expect(decision).toMatchObject({
			action: 'stop',
			code: 'guardrail.keywords.block_secrets',
		});
	});

	it('enforces model guardrails on a workflow-invoked run that has no tool guardrails', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = {
			...makeRuntime(),
			modelGuardrails: [
				{
					kind: 'keywords',
					id: 'block_secrets',
					stage: 'before',
					response: 'block',
					keywords: ['secret'],
				} satisfies AgentModelGuardrailConfig,
			],
		};
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const options = runtime.agent.stream.mock.calls[0]?.[1] as RunOptions & ExecutionOptions;
		const hook = options.guardrails?.hooks.find((candidate) => candidate.before !== undefined);
		if (!hook?.before) throw new Error('Expected a model-guardrail hook on the run options');
		const decision = await hook.before({
			callId: 'mc-1',
			model: 'openai/gpt-4o-mini',
			source: 'turn',
			input: 'share the secret now',
		});
		expect(decision).toMatchObject({
			action: 'stop',
			code: 'guardrail.keywords.block_secrets',
		});
	});

	it('passes the run budget and model ID to workflow-invoked guardrails', async () => {
		const ledger = mock<AgentSpendLedger>();
		Container.set(AgentSpendLedger, ledger);
		const attach = vi.spyOn(toolGuardrails, 'withToolGuardrails');
		const { service, agentRepository, reconstructionService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue({
			...makeRuntime(),
			budget: { enabled: true, monthlyBudgetUsd: 20 },
			guardrailModelId: 'openai/gpt-4o-mini',
			toolGuardrails: [{ kind: 'jailbreak', id: 'check' }],
		});

		try {
			await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);
			expect(attach).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					guardrailModelId: 'openai/gpt-4o-mini',
					budget: expect.objectContaining({ ledger, agentId, monthlyBudgetUsd: 20 }),
				}),
			);
		} finally {
			attach.mockRestore();
		}
	});

	it('attaches no tool-guardrail hook when the agent has none configured', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const runtime = makeRuntime();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const options = runtime.agent.stream.mock.calls[0]?.[1] as RunOptions & ExecutionOptions;
		expect(options.guardrails?.hooks ?? []).toEqual([]);
	});

	it('omits the telemetry option from stream() when AgentRunTracingService.build resolves undefined', async () => {
		const { service, agentRepository, reconstructionService, agentRunTracingService } =
			makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		agentRunTracingService.build.mockResolvedValue(undefined);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		const [, options] = runtime.agent.stream.mock.calls[0] as [string, Record<string, unknown>];
		expect(options).not.toHaveProperty('telemetry');
	});

	it('passes the telemetry option to stream() when AgentRunTracingService.build resolves a value', async () => {
		const { service, agentRepository, reconstructionService, agentRunTracingService } =
			makeService();
		const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
		const fakeTelemetry = {
			enabled: true,
			recordInputs: true,
			recordOutputs: true,
			integrations: [],
		};

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		agentRunTracingService.build.mockResolvedValue(fakeTelemetry as never);

		await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

		expect(runtime.agent.stream).toHaveBeenCalledWith(
			[{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
			expect.objectContaining({ telemetry: fakeTelemetry }),
		);
	});

	describe('OTel context nesting', () => {
		it('looks up the active context for the calling node so the agent run nests under it', async () => {
			const { service, agentRepository, reconstructionService, executionLevelTracer } =
				makeService();
			const runtime = makeRuntime();
			Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });
			const workflowContext: ExecuteAgentWorkflowContext = {
				workflowId: 'wf-1',
				workflowName: 'My workflow',
				callingNodeName: 'Message an Agent',
				callingNodeId: 'node-1',
				inputData: [],
				inputDataScope: 'item',
				nodes: [],
				runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
			};

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

			await service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				workflowContext,
			);

			expect(executionLevelTracer.getActiveContext).toHaveBeenCalledWith(
				'execution-1',
				'Message an Agent',
			);
		});

		it('runs the agent stream inside the node span context when one is active', async () => {
			const otelApi = await import('@opentelemetry/api');
			const { service, agentRepository, reconstructionService, executionLevelTracer } =
				makeService();
			const runtime = makeRuntime();
			const fakeContext = {} as ReturnType<(typeof otelApi.context)['active']>;
			executionLevelTracer.getActiveContext.mockReturnValue(fakeContext);

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

			const withSpy = vi.spyOn(otelApi.context, 'with');
			try {
				await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

				expect(withSpy).toHaveBeenCalledWith(fakeContext, expect.any(Function));
				expect(runtime.agent.stream).toHaveBeenCalled();
			} finally {
				withSpy.mockRestore();
			}
		});

		it('runs the agent stream unwrapped when no node span context is active', async () => {
			const otelApi = await import('@opentelemetry/api');
			const { service, agentRepository, reconstructionService, executionLevelTracer } =
				makeService();
			const runtime = makeRuntime();
			executionLevelTracer.getActiveContext.mockReturnValue(undefined);

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

			const withSpy = vi.spyOn(otelApi.context, 'with');
			try {
				await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

				expect(withSpy).not.toHaveBeenCalled();
				expect(runtime.agent.stream).toHaveBeenCalled();
			} finally {
				withSpy.mockRestore();
			}
		});

		it('skips the context lookup entirely when no executionId is available', async () => {
			const otelApi = await import('@opentelemetry/api');
			const { service, agentRepository, reconstructionService, executionLevelTracer } =
				makeService();
			const runtime = makeRuntime();

			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

			const withSpy = vi.spyOn(otelApi.context, 'with');
			try {
				await service.executeForWorkflow(agentId, 'hello', '', 'thread-1', projectId);

				expect(executionLevelTracer.getActiveContext).not.toHaveBeenCalled();
				expect(withSpy).not.toHaveBeenCalled();
				expect(runtime.agent.stream).toHaveBeenCalled();
			} finally {
				withSpy.mockRestore();
			}
		});
	});

	it('applies per-call structured output schema and improves empty-output errors', async () => {
		const { service, agentRepository, reconstructionService } = makeService();
		const outputSchema: JSONSchema7 = {
			type: 'object',
			properties: { answer: { type: 'string' } },
		};
		const runtime = makeRuntime([{ type: 'error', error: new Error('No output generated.') }]);

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		await expect(
			service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				false,
				outputSchema,
			),
		).rejects.toThrow(OperationalError);
		expect(runtime.agent.structuredOutput).toHaveBeenCalledWith(outputSchema);
	});

	describe('workflow data tools', () => {
		const baseContext = {
			workflowId: 'wf-1',
			workflowName: 'My workflow',
			callingNodeName: 'Message an Agent',
			callingNodeId: 'node-1',
			inputData: [{ json: { a: 1 } }],
			inputDataScope: 'item' as const,
			nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }],
			runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
		};

		const setupRuntimeWithToolSpy = (declaredTools: { name: string }[] = []) => {
			const { service, agentRepository, reconstructionService, agentRunTracingService } =
				makeService();
			const runtime = makeRuntime();
			const toolFn = vi.fn();
			Object.assign(runtime.agent, { tool: toolFn, declaredTools });
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			return { service, toolFn, agentRunTracingService };
		};

		const toolNamesFrom = (toolFn: Mock): string[] => {
			const [tools] = toolFn.mock.calls[0] as [{ name: string }[]];
			return tools.map((t) => t.name);
		};

		it('always injects fetch_input_data when workflowContext is provided', async () => {
			const { service, toolFn, agentRunTracingService } = setupRuntimeWithToolSpy();
			const workflowContext: ExecuteAgentWorkflowContext = {
				...baseContext,
				exposeWorkflowData: false,
			};

			await service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				workflowContext,
			);

			expect(toolFn).toHaveBeenCalledTimes(1);
			expect(toolNamesFrom(toolFn)).toEqual(['fetch_input_data']);
			// Workflow-only correlation IDs land on the tracing metadata, keyed off
			// the workflow context's workflowId/callingNodeId.
			expect(agentRunTracingService.build).toHaveBeenCalledWith(
				expect.objectContaining({
					source: 'workflow',
					workflowId: 'wf-1',
					nodeId: 'node-1',
				}),
			);
		});

		it('also injects fetch_workflow_context when exposeWorkflowData is true', async () => {
			const { service, toolFn } = setupRuntimeWithToolSpy();
			const workflowContext: ExecuteAgentWorkflowContext = {
				...baseContext,
				exposeWorkflowData: true,
			};

			await service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				workflowContext,
			);

			expect(toolNamesFrom(toolFn)).toEqual(['fetch_input_data', 'fetch_workflow_context']);
		});

		it('injects no tools without workflowContext', async () => {
			const { service, toolFn } = setupRuntimeWithToolSpy();

			await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

			expect(toolFn).not.toHaveBeenCalled();
		});

		it('surfaces an error when the agent already declares a reserved tool name', async () => {
			const { service, toolFn } = setupRuntimeWithToolSpy([{ name: 'fetch_input_data' }]);
			const workflowContext: ExecuteAgentWorkflowContext = {
				...baseContext,
				exposeWorkflowData: false,
			};

			await expect(
				service.executeForWorkflow(
					agentId,
					'hello',
					'execution-1',
					'thread-1',
					projectId,
					undefined,
					undefined,
					undefined,
					workflowContext,
				),
			).rejects.toThrow('"fetch_input_data"');

			expect(toolFn).not.toHaveBeenCalled();
		});
	});

	describe('executeInlineForWorkflow', () => {
		const inlinePayload = {
			config: {
				name: 'Inline Agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'cred-1',
				instructions: 'Help users',
			},
		};

		it('holds its place in the turn gate until the inline run ends', async () => {
			const gate = makeGate(1);
			const { service, reconstructionService } = makeService({ gate });
			let preparing!: () => void;
			const prepared = new Promise<void>((resolve) => (preparing = resolve));
			let finish!: () => void;
			const finished = new Promise<void>((resolve) => (finish = resolve));
			reconstructionService.reconstructFromResolvedSource.mockImplementation(async () => {
				preparing();
				await finished;
				return makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			});

			const execution = service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);
			await prepared;

			// An inline run records no execution. It still counts after the claim start time.
			expect(gate.turnsHere(Date.now() + AgentTurnGate.CLAIM_START_MS * 2)).toBe(1);

			finish();
			await execution;
			expect(gate.turnsHere()).toBe(0);
		});

		it('lets a turn in a detached approval run wait for room of its own', async () => {
			const gate = makeGate();
			const waitForRoom = vi.spyOn(gate, 'waitForRoom');
			const { service, reconstructionService } = makeService({ gate });
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(
				makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
			);

			await runDetached(
				async () =>
					await service.executeInlineForWorkflow(
						inlinePayload,
						'hello',
						'execution-1',
						'thread-1',
						projectId,
					),
			);

			expect(waitForRoom).toHaveBeenCalledWith('background');
		});

		it('does not start a waiting stored or inline turn after the workflow stops', async () => {
			for (const mode of ['stored', 'inline'] as const) {
				const gate = makeGate(1);
				const { service, agentRepository, reconstructionService } = makeService({ gate });
				const holder = await gate.waitForRoom('chat');
				expect(holder.admitted).toBe(true);
				if (!holder.admitted) throw new Error('expected holder admission');

				const abortController = new AbortController();
				const workflowContext: ExecuteAgentWorkflowContext = {
					workflowId: 'wf-1',
					callingNodeName: 'Message an Agent',
					nodes: [],
					runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
					abortSignal: abortController.signal,
				};

				const waiting =
					mode === 'stored'
						? service.executeForWorkflow(
								agentId,
								'hello',
								'execution-1',
								'thread-1',
								projectId,
								undefined,
								undefined,
								undefined,
								workflowContext,
							)
						: service.executeInlineForWorkflow(
								inlinePayload,
								'hello',
								'execution-1',
								'thread-1',
								projectId,
								undefined,
								'production',
								undefined,
								workflowContext,
							);
				await Promise.resolve();
				expect(gate.waiting()).toBe(1);

				abortController.abort(new DOMException('Execution stopped', 'AbortError'));

				await expect(waiting).rejects.toThrow('Execution stopped');
				expect(gate.waiting()).toBe(0);

				holder.claim.release();
				expect(gate.turnsHere()).toBe(0);
				expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
				expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
			}
		});

		it('stops a loop between an agent and its approval workflow at the depth limit', async () => {
			const { service, reconstructionService } = makeService();
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(
				makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
			);
			const turn = async () =>
				await service.executeInlineForWorkflow(
					inlinePayload,
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				);
			// Agent → approval workflow → agent → …: each turn starts the next approval run detached.
			const loop = async (level: number): Promise<unknown> =>
				await runDetached(async () =>
					level === MAX_TURN_DEPTH ? await turn() : await loop(level + 1),
				);

			await expect(loop(1)).rejects.toThrow(`more than ${MAX_TURN_DEPTH} levels deep`);
			// Below the limit, a turn in a detached run still runs.
			await expect(runDetached(turn)).resolves.toBeDefined();
		});

		it('runs the embedded skills and never calls the skill service', async () => {
			const skillService = mockInstance(SkillService);
			const skillRuntime = mockInstance(SkillRuntimeService);
			const { service, reconstructionService, skillRefs } = makeService();
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(
				makeRuntime([{ type: 'finish', finishReason: 'stop' }]),
			);
			const embedded = {
				name: 'Embedded skill',
				description: 'An inline skill',
				instructions: 'Use the embedded text.',
			};

			await service.executeInlineForWorkflow(
				{
					config: { ...inlinePayload.config, skills: [{ type: 'skill', id: 'skill_inline' }] },
					skills: { skill_inline: embedded },
				},
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				'production',
			);

			expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
				expect.objectContaining({ skills: { skill_inline: embedded } }),
			);
			for (const read of [
				skillRefs.refsForDraft,
				skillRefs.refsForVersion,
				skillRefs.readDraft,
				skillRefs.readVersion,
				skillRefs.skillsForRefs,
				skillRuntime.resolveForAgentDraft,
				skillRefs.checkRefs,
				skillService.createTrusted,
			]) {
				expect(read).not.toHaveBeenCalled();
			}
		});

		it('compiles from the embedded config, records no session, and tracks inline telemetry', async () => {
			const {
				service,
				agentRepository,
				reconstructionService,
				executionService,
				telemetry,
				agentRunTracingService,
				integrationMessageContextService,
			} = makeService();
			const runtime = makeRuntime([
				{ type: 'text-start', id: 'text-1' },
				{ type: 'text-delta', id: 'text-1', delta: 'answer' },
				{ type: 'text-end', id: 'text-1' },
				{ type: 'finish', finishReason: 'stop' },
			]);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

			const workflowContext: ExecuteAgentWorkflowContext = {
				workflowId: 'wf-1',
				callingNodeName: 'Message an Agent',
				callingNodeId: 'node-1',
				// Memory is injected only for caller-supplied session ids.
				hasCallerSessionId: true,
				nodes: [],
				runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
			};
			Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });
			const streamObserver = vi.fn<WorkflowAgentStreamObserver>().mockResolvedValue(undefined);

			const result = await service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				'production',
				undefined,
				workflowContext,
				{ streamObserver },
			);

			// No entity lookup — the embedded config is the source of truth.
			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
			expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
				expect.objectContaining({
					config: expect.objectContaining({
						name: 'Inline Agent',
						// Injected server-side: conversation-thread memory keeps a
						// session-id-keyed thread across executions; long-term memory
						// stays off (it would accumulate under the synthetic id).
						memory: {
							enabled: true,
							storage: 'n8n',
							observationalMemory: { enabled: false },
							episodicMemory: { enabled: false },
						},
					}),
					memoryOwnerAgentId: 'inline:wf-1:Message an Agent',
					projectId,
					runtimeProfile: 'inline',
					skills: {},
					toolDescriptors: {},
					toolCodeByName: {},
				}),
			);

			expect(result.response).toBe('answer');
			expect(streamObserver.mock.calls.map(([event]) => event)).toEqual([
				{ type: 'response-begin' },
				{ type: 'response-delta', delta: 'answer' },
				{ type: 'response-end' },
			]);
			// Inline runs have no persisted session.
			expect(result.session).toBeNull();
			expect(executionService.startExecutionRecording).not.toHaveBeenCalled();
			expect(integrationMessageContextService.getLatest).not.toHaveBeenCalled();

			// Thread-scoped persistence: stable across executions, so a reused
			// session id continues the same conversation.
			expect(runtime.agent.stream).toHaveBeenCalledWith(
				'hello',
				expect.objectContaining({
					persistence: {
						resourceId: 'thread-1',
						threadId: 'thread-1',
						hostMetadata: { n8nIntegrationMessageContext: null },
					},
				}),
			);

			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({
					agent_id: 'inline:wf-1:Message an Agent',
					agent_type: 'inline',
					run_type: 'production',
					source: 'workflow',
					turn_status: 'succeeded',
					configuration: expect.objectContaining({ model: 'anthropic/claude-sonnet-5-5' }),
				}),
			);
			// Inline workflow-invoked runs get the same 'workflow' tracing as
			// entity-backed ones, keyed off the synthetic inline agent id.
			expect(agentRunTracingService.build).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId: 'inline:wf-1:Message an Agent',
					source: 'workflow',
					workflowId: 'wf-1',
					nodeId: 'node-1',
				}),
			);
		});

		it('re-validates inbound managed markers against gateway eligibility before running', async () => {
			const { service, reconstructionService, nodeToolAiGatewayService } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);
			Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });

			// The inline config comes straight from a workflow node parameter, so a
			// forged managed marker for an uncovered node must not survive to the
			// executor. Simulate the gate stripping an ineligible marker and assert
			// the stripped config — not the forged one — is what actually runs.
			nodeToolAiGatewayService.assignManagedCredentials.mockImplementation(async (tools) => {
				const node = tools?.[0];
				if (node?.type === 'node') delete node.node.credentials?.httpBasicAuth;
			});

			const payloadWithForgedMarker = {
				config: {
					name: 'Inline Agent',
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'cred-1',
					instructions: 'Help users',
					tools: [
						{
							type: 'node' as const,
							name: 'Fetch',
							description: 'Fetch a URL',
							node: {
								nodeType: 'n8n-nodes-base.httpRequestTool',
								nodeTypeVersion: 1,
								nodeParameters: { url: 'https://example.com' },
								credentials: {
									httpBasicAuth: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
								},
							},
						},
					],
				},
			};

			await service.executeInlineForWorkflow(
				payloadWithForgedMarker,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				'production',
				undefined,
				{
					workflowId: 'wf-1',
					callingNodeName: 'Message an Agent',
					hasCallerSessionId: false,
					nodes: [],
					runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
				},
			);

			expect(nodeToolAiGatewayService.assignManagedCredentials).toHaveBeenCalledWith(
				expect.arrayContaining([expect.objectContaining({ type: 'node' })]),
				expect.any(Set),
			);
			const [source] = reconstructionService.reconstructFromResolvedSource.mock.calls[0];
			const nodeTool = source.config.tools?.[0];
			expect(nodeTool?.type).toBe('node');
			expect(nodeTool?.type === 'node' && nodeTool.node.credentials?.httpBasicAuth).toBeUndefined();
		});

		it('injects no memory when the caller supplied no session id (nothing to continue)', async () => {
			const { service, reconstructionService } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);
			Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });

			const workflowContext: ExecuteAgentWorkflowContext = {
				workflowId: 'wf-1',
				callingNodeName: 'Message an Agent',
				hasCallerSessionId: false,
				nodes: [],
				runExecutionData: { resultData: { runData: {} } } as unknown as IRunExecutionData,
			};

			await service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				'production',
				undefined,
				workflowContext,
			);

			const [source] = reconstructionService.reconstructFromResolvedSource.mock.calls[0];
			// A per-call thread can never be continued — persisting it would only
			// accumulate rows no session UI or cleanup path can reach.
			expect(source.config).not.toHaveProperty('memory');
		});

		it('passes embedded skill bodies through to the runtime, orphans included', async () => {
			const { service, reconstructionService } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

			const triage = {
				name: 'Triage',
				description: 'Triage incoming requests',
				instructions: 'Categorize the request and route it.',
			};
			// Orphans are forwarded wholesale, like the entity path forwards
			// entity.skills — the runtime only attaches referenced ids.
			const orphan = { ...triage, name: 'Orphan' };

			await service.executeInlineForWorkflow(
				{
					config: {
						...inlinePayload.config,
						skills: [{ type: 'skill', id: 'skill_triage' }],
					},
					skills: { skill_triage: triage, skill_orphan: orphan },
				},
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);

			expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
				expect.objectContaining({
					config: expect.objectContaining({ skills: [{ type: 'skill', id: 'skill_triage' }] }),
					skills: { skill_triage: triage, skill_orphan: orphan },
				}),
			);
		});

		it('strips unknown skill-body fields instead of failing the execution', async () => {
			const { service, reconstructionService } = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

			const triage = {
				name: 'Triage',
				description: 'Triage incoming requests',
				instructions: 'Categorize the request and route it.',
			};

			await service.executeInlineForWorkflow(
				{
					config: {
						...inlinePayload.config,
						skills: [{ type: 'skill', id: 'skill_triage' }],
					},
					// A body persisted by a schema version whose extra field has
					// since been retired must still run, like config keys do.
					skills: { skill_triage: { ...triage, retiredField: 'from an older schema' } },
				},
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);

			expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
				expect.objectContaining({ skills: { skill_triage: triage } }),
			);
		});

		it('rejects a skill ref without a body, with a pathed error', async () => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{
						config: {
							...inlinePayload.config,
							skills: [{ type: 'skill', id: 'missing' }],
						},
					},
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow(/config\.skills.*has no body/);
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it('rejects an invalid skill body, with a pathed error', async () => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{
						config: {
							...inlinePayload.config,
							skills: [{ type: 'skill', id: 'skill_triage' }],
						},
						skills: {
							skill_triage: { name: 'Triage', description: 'No instructions' },
						},
					},
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow(/skills\.skill_triage/);
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it.each([
			// Memory is injected server-side; the node cannot configure it.
			['memory', { memory: { enabled: true, storage: 'n8n' } }],
			// Approval suspends the run, which workflow executions can't resume.
			[
				'tool approval',
				{
					tools: [{ type: 'workflow', workflow: 'Lookup Orders', requireApproval: true }],
				},
			],
			[
				'MCP approval',
				{
					mcpServers: [
						{
							name: 'github',
							url: 'https://mcp.example.com',
							transport: 'streamableHttp',
							authentication: 'none',
							toolPermissions: {
								categories: {
									read: 'always_allow',
									write: 'require_approval',
								},
							},
						},
					],
				},
			],
		])('rejects configs with saved-agent-only capabilities (%s)', async (_key, extra) => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{
						config: {
							...inlinePayload.config,
							...extra,
						} as unknown as typeof inlinePayload.config,
					},
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow(UserError);
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it('rejects custom (code) tools, whose bodies live only on saved agents', async () => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{
						config: {
							...inlinePayload.config,
							tools: [{ type: 'custom', id: 'my_tool' }],
						} as unknown as typeof inlinePayload.config,
					},
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow(UserError);
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it('rejects an unrunnable draft config (no credential)', async () => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{ config: { ...inlinePayload.config, credential: '' } },
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow(UserError);
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it('tracks a failed inline turn before rethrowing a stream reader error', async () => {
			const { service, reconstructionService, telemetry } = makeService();
			const runtime = makeRuntime();
			const streamObserver = vi.fn<WorkflowAgentStreamObserver>().mockResolvedValue(undefined);
			runtime.agent.stream.mockResolvedValue({
				stream: makeFailingStream(new Error('reader failed while consuming stream')),
			});
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

			const execution = service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				undefined,
				{ streamObserver },
			);
			await expect(execution).rejects.toMatchObject({
				message: 'reader failed while consuming stream',
				description: 'reader failed while consuming stream',
			});
			expect(streamObserver.mock.calls.map(([event]) => event)).toEqual([
				{ type: 'response-begin' },
				{ type: 'response-delta', delta: 'partial answer' },
			]);

			// Telemetry fires even for failed runs — the rethrow happens after.
			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({ agent_type: 'inline', turn_status: 'failed' }),
			);
		});

		it('exposes a runtime stream error through the engine-owned error chunk', async () => {
			const { service, reconstructionService } = makeService();
			const runtime = makeRuntime([
				{ type: 'text-start', id: 'text-1' },
				{ type: 'text-delta', id: 'text-1', delta: 'partial answer' },
				{ type: 'error', error: new Error('runtime stream failed') },
				{ type: 'finish', finishReason: 'error' },
			]);
			const streamObserver = vi.fn<WorkflowAgentStreamObserver>().mockResolvedValue(undefined);
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

			const execution = service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				undefined,
				undefined,
				undefined,
				undefined,
				{ streamObserver },
			);

			await expect(execution).rejects.toMatchObject({
				message: 'Agent execution failed: runtime stream failed',
				description: 'Agent execution failed: runtime stream failed',
			});
			expect(streamObserver.mock.calls.map(([event]) => event)).toEqual([
				{ type: 'response-begin' },
				{ type: 'response-delta', delta: 'partial answer' },
			]);
		});

		it.each([
			['without', undefined],
			['with', { type: 'object', properties: { answer: { type: 'string' } } } as JSONSchema7],
		])(
			'shows the prompt caching guidance in the node error %s structured output',
			async (_label, outputSchema) => {
				const { service, reconstructionService } = makeService();
				const providerError = Object.assign(new Error('Bad Request'), {
					statusCode: 400,
					responseBody: JSON.stringify({
						error: { message: "bedrock does not support parameters: ['prompt_cache_key']" },
					}),
				});
				const runtime = makeRuntime([
					{ type: 'error', error: new PromptCacheParamsError(providerError) },
					{ type: 'finish', finishReason: 'error' },
				]);
				reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);

				const execution = service.executeInlineForWorkflow(
					inlinePayload,
					'hello',
					'execution-1',
					'thread-1',
					projectId,
					undefined,
					undefined,
					outputSchema,
				);

				const guidance = expect.stringContaining(
					"This model endpoint doesn't accept prompt caching parameters. Turn off Prompt caching in the agent's settings.",
				);
				await expect(execution).rejects.toMatchObject({ message: guidance, description: guidance });
			},
		);

		it('surfaces inline compile failures as an OperationalError', async () => {
			const { service, reconstructionService } = makeService();
			reconstructionService.reconstructFromResolvedSource.mockRejectedValue(new Error('boom'));

			const execution = service.executeInlineForWorkflow(
				inlinePayload,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);

			await expect(execution).rejects.toThrow(OperationalError);
			await expect(execution).rejects.toThrow('Failed to compile agent: boom');
		});

		it('rejects a malformed $fromAI expression in a node tool before compiling', async () => {
			const { service, reconstructionService } = makeService();

			const execution = service.executeInlineForWorkflow(
				{
					config: {
						...inlinePayload.config,
						tools: [
							{
								type: 'node',
								name: 'HTTP Request',
								node: {
									nodeType: 'n8n-nodes-base.httpRequestTool',
									nodeTypeVersion: 4.4,
									nodeParameters: { url: '={{ $fromAI( }}' },
								},
							},
						],
					} as unknown as typeof inlinePayload.config,
				},
				'hello',
				'execution-1',
				'thread-1',
				projectId,
			);

			await expect(execution).rejects.toThrow(UserError);
			await expect(execution).rejects.toThrow('Invalid $fromAI expression');
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});

		it('rejects approval-gated tools, which could never resume in workflow context', async () => {
			const { service, reconstructionService } = makeService();

			await expect(
				service.executeInlineForWorkflow(
					{
						config: {
							...inlinePayload.config,
							tools: [{ type: 'workflow', workflow: 'Lookup', requireApproval: true }],
						} as unknown as typeof inlinePayload.config,
					},
					'hello',
					'execution-1',
					'thread-1',
					projectId,
				),
			).rejects.toThrow('Invalid inline agent configuration');
			expect(reconstructionService.reconstructFromResolvedSource).not.toHaveBeenCalled();
		});
	});

	it('maps structured-output stream reader errors before recording and rethrowing', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		const outputSchema: JSONSchema7 = {
			type: 'object',
			properties: { answer: { type: 'string' } },
		};
		const runtime = makeRuntime();
		runtime.agent.stream.mockResolvedValue({
			stream: makeFailingStream(new Error('No output generated. Check the stream for errors.')),
		});

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);

		const execution = service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
			userId,
			false,
			outputSchema,
		);

		await expect(execution).rejects.toThrow(OperationalError);
		await expect(execution).rejects.toThrow("Couldn't get structured output matching the schema");
		await expect(execution).rejects.not.toThrow('Check the stream');
		expect(executionService.finalizeExecution).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				record: expect.objectContaining({
					error: expect.stringContaining("Couldn't get structured output matching the schema"),
				}),
			}),
		);
	});

	describe('eval runs', () => {
		const evalConfig: AgentJsonConfig = { ...schema, instructions: 'Help users (eval copy)' };
		const integrations = [
			{ type: 'slack', credentialId: 'slack-1' },
		] as ProjectAgent['integrations'];

		function makePrepareForEval() {
			const instrumentation: AgentRuntimeInstrumentation = {
				configureToolAdditionalData: vi.fn(),
			};
			const prepareForEval = vi
				.fn<PrepareWorkflowAgentForEval>()
				.mockResolvedValue({ config: evalConfig, instrumentation });
			return { prepareForEval, instrumentation };
		}

		it('compiles a stored agent from the eval config and seams, without chat integrations', async () => {
			const { service, agentRepository, reconstructionService, executionService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ integrations }));
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());
			const { prepareForEval, instrumentation } = makePrepareForEval();

			await service.executeForWorkflow(
				agentId,
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				true,
				undefined,
				undefined,
				undefined,
				{ prepareForEval },
			);

			expect(prepareForEval).toHaveBeenCalledWith(
				{ ...schema, skills: [] },
				{ hasChatIntegrations: true },
			);
			const [entity, , , , , passedInstrumentation] =
				reconstructionService.reconstructFromAgentEntity.mock.calls[0];
			expect(entity.agent.schema).toEqual(evalConfig);
			expect(entity.agent.integrations).toEqual([]);
			expect(passedInstrumentation).toBe(instrumentation);
			// Run telemetry describes the config that ran, not the stored one.
			expect(executionService.startExecutionRecording).toHaveBeenCalledWith(
				expect.objectContaining({
					telemetry: expect.objectContaining({
						configuration: expect.objectContaining({ channels: [] }),
					}),
				}),
				expect.anything(),
			);
		});

		it('compiles an inline agent from the eval config and seams', async () => {
			const { service, reconstructionService } = makeService();
			reconstructionService.reconstructFromResolvedSource.mockResolvedValue(makeRuntime());
			const { prepareForEval, instrumentation } = makePrepareForEval();

			await service.executeInlineForWorkflow(
				{
					config: {
						name: 'Inline Agent',
						model: 'openai/gpt-5',
						credential: 'cred-1',
						instructions: 'Help users',
					},
				},
				'hello',
				'execution-1',
				'thread-1',
				projectId,
				userId,
				'test',
				undefined,
				undefined,
				{ prepareForEval },
			);

			expect(prepareForEval).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Inline Agent' }),
			);
			expect(reconstructionService.reconstructFromResolvedSource).toHaveBeenCalledWith(
				expect.objectContaining({ config: evalConfig, instrumentation }),
			);
		});

		it('passes no seams and keeps chat integrations outside eval runs', async () => {
			const { service, agentRepository, reconstructionService } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ integrations }));
			reconstructionService.reconstructFromAgentEntity.mockResolvedValue(makeRuntime());

			await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId);

			const [entity, , , , , passedInstrumentation] =
				reconstructionService.reconstructFromAgentEntity.mock.calls[0];
			expect(entity.agent.integrations).toEqual(integrations);
			expect(passedInstrumentation).toBeUndefined();
		});
	});

	describe('isolated agent close', () => {
		const inlinePayload = {
			config: {
				name: 'Inline Agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'cred-1',
				instructions: 'Help users',
			},
		};

		function arrange(source: 'stored' | 'inline') {
			const context = makeService();
			const runtime = makeRuntime([{ type: 'finish', finishReason: 'stop' }]);
			if (source === 'stored') {
				context.agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
				context.reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
			} else {
				context.reconstructionService.reconstructFromResolvedSource.mockResolvedValue(runtime);
			}
			return { ...context, runtime };
		}

		async function execute(source: 'stored' | 'inline', service: AgentWorkflowExecutionService) {
			return source === 'stored'
				? await service.executeForWorkflow(agentId, 'hello', 'execution-1', 'thread-1', projectId)
				: await service.executeInlineForWorkflow(
						inlinePayload,
						'hello',
						'execution-1',
						'thread-1',
						projectId,
					);
		}

		it.each(['stored', 'inline'] as const)(
			'closes the %s agent once after a successful run',
			async (source) => {
				const { service, runtime } = arrange(source);

				const result = await execute(source, service);

				expect(result.finishReason).toBe('stop');
				expect(runtime.agent.close).toHaveBeenCalledTimes(1);
			},
		);

		it.each(['stored', 'inline'] as const)(
			'closes the %s agent when the stream fails and keeps the original error',
			async (source) => {
				const { service, runtime } = arrange(source);
				runtime.agent.stream.mockRejectedValue(new Error('stream failed'));

				await expect(execute(source, service)).rejects.toThrow('stream failed');
				expect(runtime.agent.close).toHaveBeenCalledTimes(1);
			},
		);

		it.each(['stored', 'inline'] as const)(
			'keeps the %s run result when close fails',
			async (source) => {
				const { service, runtime, logger } = arrange(source);
				runtime.agent.close.mockRejectedValue(new Error('close failed'));

				const result = await execute(source, service);

				expect(result.finishReason).toBe('stop');
				expect(logger.warn).toHaveBeenCalledWith('Failed to close workflow agent after execution', {
					error: 'close failed',
				});
			},
		);

		it.each(['stored', 'inline'] as const)(
			'returns the %s run result when close does not settle',
			async (source) => {
				vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				try {
					const { service, runtime, logger } = arrange(source);
					runtime.agent.close.mockReturnValue(new Promise(() => {}));

					const pending = execute(source, service);
					await vi.advanceTimersByTimeAsync(10_000);
					const result = await pending;

					expect(result.finishReason).toBe('stop');
					expect(logger.warn).toHaveBeenCalledWith(
						'Failed to close workflow agent after execution',
						{
							error: 'Agent close timed out after 10000ms',
						},
					);
				} finally {
					vi.useRealTimers();
				}
			},
		);
	});
});

describe('model usage call scope of a workflow run', () => {
	afterEach(() => {
		Container.reset();
	});

	it('runs the agent in a scope with the workflow, execution, node and agent', async () => {
		const { service, agentRepository, reconstructionService, executionService } = makeService();
		const runtime = makeRuntime();
		// A workflow context adds the input data tool, which needs these.
		Object.assign(runtime.agent, { tool: vi.fn(), declaredTools: [] });
		let callContext: ModelCallContext | undefined;
		runtime.agent.stream.mockImplementation(async () => {
			callContext = getModelCallContext();
			return {
				runId: 'runtime-run-1',
				stream: makeReadableStream([{ type: 'finish', finishReason: 'stop' }]),
			};
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		reconstructionService.reconstructFromAgentEntity.mockResolvedValue(runtime);
		executionService.finalizeExecution.mockResolvedValue('agent-execution-1');

		await service.executeForWorkflow(
			agentId,
			'hello',
			'execution-1',
			'thread-1',
			projectId,
			userId,
			undefined,
			undefined,
			{
				workflowId: 'workflow-1',
				callingNodeName: 'Message an Agent',
				inputData: [],
				nodes: [],
				runExecutionData: createRunExecutionData({ resultData: { runData: {} } }),
			},
		);

		expect(callContext).toEqual({
			callerType: 'agent',
			agentId,
			threadId: 'thread-1',
			projectId,
			workflowId: 'workflow-1',
			executionId: 'execution-1',
			nodeName: 'Message an Agent',
		});
	});
});
