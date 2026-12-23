import { describe, expect, it, vi } from 'vitest';

import type { WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
} from '../../lifecycle-events';
import type { OrchestrationMessage, WorkQueuePublisher } from '../../queue';
import { ExecutionStartHandler } from '../execution-start-handler';
import type { ExecutionRecord, ExecutionStore } from '../execution-store';
import type { StepStore } from '../step-store';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

/** A publisher fake; tests that care assert on `publish`. */
function makeLifecycleEventPublisher(): LifecycleEventPublisher {
	return { publish: vi.fn(), stop: vi.fn() };
}

/** Handler with a throwaway publisher, for the tests that ignore it. */
function makeHandler(
	executionStore: ExecutionStore,
	stepStore: StepStore,
	queue: WorkQueuePublisher<OrchestrationMessage>,
	lifecycleEventPublisher: LifecycleEventPublisher = makeLifecycleEventPublisher(),
): ExecutionStartHandler {
	return new ExecutionStartHandler(
		executionStore,
		stepStore,
		queue,
		new LifecycleEventPublisherFactory(lifecycleEventPublisher),
	);
}

function makeExecutionStore(overrides: Partial<ExecutionStore> = {}): ExecutionStore {
	return {
		createExecution: vi.fn(),
		loadExecution: vi.fn(),
		loadExecutionStatus: vi.fn(),
		transitionStatus: vi.fn().mockResolvedValue(true),
		finishExecution: vi.fn().mockResolvedValue(null),
		cancelExecution: vi.fn().mockResolvedValue(null),
		loadSeededOutputs: vi.fn().mockResolvedValue(new Map()),
		loadDeadline: vi.fn().mockResolvedValue(null),
		findExecutionsPastDeadline: vi.fn().mockResolvedValue([]),
		nextDeadline: vi.fn().mockResolvedValue(null),
		findStaleQueuedExecutions: vi.fn(),
		renewQueuedExecution: vi.fn(),
		refreshLiveStatus: vi.fn(),
		loadLiveSubExecutionIds: vi.fn().mockResolvedValue([]),
		findPrunableExecutions: vi.fn(),
		findRetentionCountCutoff: vi.fn(),
		deleteEndedExecutions: vi.fn(),
		loadErrorWorkflowState: vi
			.fn()
			.mockResolvedValue({ dueAt: null, hasErrorExecution: false, workflow: {} }),
		findDueErrorWorkflows: vi.fn().mockResolvedValue([]),
		deferErrorWorkflow: vi.fn().mockResolvedValue(true),
		clearErrorWorkflowDue: vi.fn(),
		...overrides,
	};
}

function makeOrchestrationQueue(): WorkQueuePublisher<OrchestrationMessage> {
	return fakeWorkQueuePublisher();
}

/** Only `createGraphSteps` is exercised here; the rest belong to other handlers. */
function makeStepStore(createGraphSteps = vi.fn()): StepStore {
	return {
		createGraphSteps,
		loadStep: vi.fn(),
		claimStep: vi.fn(),
		completeStep: vi.fn(),
		suspendStep: vi.fn(),
		resumeStep: vi.fn(),
		resumeDueSteps: vi.fn().mockResolvedValue([]),
		nextWaitDeadline: vi.fn().mockResolvedValue(null),
		findStaleQueuedSteps: vi.fn().mockResolvedValue([]),
		renewQueuedStep: vi.fn(),
		findStaleRunningSteps: vi.fn().mockResolvedValue([]),
		failStaleRunningStep: vi.fn(),
		requeueStaleRunningStep: vi.fn(),
		findStaleSettledSteps: vi.fn().mockResolvedValue([]),
		renewSettledStep: vi.fn(),
		acknowledgeSettledStep: vi.fn(),
		findStaleRoundSteps: vi.fn(),
		renewRoundStep: vi.fn(),
		acknowledgeStartedRound: vi.fn(),
		failStep: vi.fn(),
		failWaitingStep: vi.fn(),
		scheduleRetry: vi.fn(),
		continueStep: vi.fn(),
		recordRound: vi.fn(),
		hasRounds: vi.fn(),
		loadRound: vi.fn(),
		loadAction: vi.fn(),
		createSpawnedSteps: vi.fn(),
		loadRoundProgress: vi.fn(),
		loadRounds: vi.fn(),
		loadSpawnedStepOutcomes: vi.fn(),
		resumeAfterRound: vi.fn(),
		cancelStep: vi.fn(),
		cancelPendingSteps: vi.fn(),
		loadGraphStepsByKeys: vi.fn().mockResolvedValue({}),
		loadGraphStepSummariesByKeys: vi.fn().mockResolvedValue({}),
		loadLatestGraphStepSummaries: vi.fn().mockResolvedValue({}),
		loadAllGraphSteps: vi.fn().mockResolvedValue([]),
		loadGraphStepsByNodeIds: vi.fn().mockResolvedValue([]),
		loadWaitingSteps: vi.fn().mockResolvedValue([]),
		countFinishedGraphSteps: vi.fn(),
		loadFailedGraphSteps: vi.fn().mockResolvedValue([]),
	};
}

function record(graph: WorkflowGraph, overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
	return {
		id: 'exec-1',
		workflowId: 'wf-1',
		status: 'running',
		mode: 'production',
		graph: { ...graph, seeded: [] },
		workflow: {},
		triggerOutputs: null,
		callerContext: { hostMode: 'trigger' },
		responseExpectation: { kind: 'none' },
		parent: null,
		finishedAt: null,
		deadline: null,
		...overrides,
	};
}

describe('ExecutionStartHandler', () => {
	it('claims the execution, records the trigger completed, and announces its completion', async () => {
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'T', type: 'trigger' },
				{ id: 'a', name: 'A', type: 'v1-node' },
			],
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
		};
		const executionStore = makeExecutionStore({
			loadExecution: vi
				.fn()
				.mockResolvedValue(record(graph, { triggerOutputs: [[{ json: { webhook: 'data' } }]] })),
		});
		const createGraphSteps = vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }]);
		const stepStore = makeStepStore(createGraphSteps);
		const queue = makeOrchestrationQueue();
		const handler = makeHandler(executionStore, stepStore, queue);

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(executionStore.transitionStatus).toHaveBeenCalledWith('exec-1', 'queued', 'running');
		// only the trigger's row — planning is the step:settled handler's job.
		// Its payload rides along as output slots, read downstream like any
		// other predecessor's outputs.
		expect(createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{
				nodeId: 'trigger',
				iteration: 0,
				status: 'completed',
				outputs: [[{ json: { webhook: 'data' } }]],
			},
		]);
		expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-trigger',
		});
	});

	it('records multi-slot trigger payloads verbatim, including dead slots', async () => {
		const graph: WorkflowGraph = {
			nodes: [{ id: 'trigger', name: 'T', type: 'trigger' }],
			edges: [],
		};
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(
				record(graph, {
					triggerOutputs: [[{ json: { i1: true } }], null, [{ json: { i2: true } }]],
				}),
			),
		});
		const createGraphSteps = vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }]);
		const stepStore = makeStepStore(createGraphSteps);
		const handler = makeHandler(executionStore, stepStore, makeOrchestrationQueue());

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{
				nodeId: 'trigger',
				iteration: 0,
				status: 'completed',
				outputs: [[{ json: { i1: true } }], null, [{ json: { i2: true } }]],
			},
		]);
	});

	it('records no slots at all when the trigger has no payload', async () => {
		// No payload means no data on any slot — every successor edge reads
		// undefined and is treated as dead, same as any other step producing nothing.
		const graph: WorkflowGraph = {
			nodes: [{ id: 'trigger', name: 'T', type: 'trigger' }],
			edges: [],
		};
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(record(graph, { triggerOutputs: null })),
		});
		const createGraphSteps = vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }]);
		const stepStore = makeStepStore(createGraphSteps);
		const handler = makeHandler(executionStore, stepStore, makeOrchestrationQueue());

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [] },
		]);
	});

	it('is a no-op when the execution cannot be claimed', async () => {
		const executionStore = makeExecutionStore({
			transitionStatus: vi.fn().mockResolvedValue(false),
		});
		const stepStore = makeStepStore();
		const queue = makeOrchestrationQueue();
		const handler = makeHandler(executionStore, stepStore, queue);

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(executionStore.loadExecution).not.toHaveBeenCalled();
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('throws instead of announcing when the trigger row was not inserted', async () => {
		// The claim makes this handler the only writer, so an existing row (empty
		// RETURNING batch) is an invariant violation, not a case to work around.
		const graph: WorkflowGraph = {
			nodes: [{ id: 'trigger', name: 'T', type: 'trigger' }],
			edges: [],
		};
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(record(graph)),
		});
		const stepStore = makeStepStore(vi.fn().mockResolvedValue([]));
		const queue = makeOrchestrationQueue();
		const handler = makeHandler(executionStore, stepStore, queue);

		await expect(
			handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' }),
		).rejects.toMatchObject({ name: 'UnexpectedError' });

		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('throws when the graph has no trigger node', async () => {
		// The start boundary rejects such graphs, so this execution should never
		// have been created — an invariant violation, not a run that failed.
		const graph: WorkflowGraph = { nodes: [{ id: 'a', name: 'A', type: 'v1-node' }], edges: [] };
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(record(graph)),
		});
		const stepStore = makeStepStore();
		const queue = makeOrchestrationQueue();
		const handler = makeHandler(executionStore, stepStore, queue);

		await expect(
			handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' }),
		).rejects.toMatchObject({ name: 'UnexpectedError' });

		expect(executionStore.finishExecution).not.toHaveBeenCalled();
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});
});

describe('ExecutionStartHandler lifecycle events', () => {
	const graph: WorkflowGraph = {
		nodes: [{ id: 'trigger', name: 'T', type: 'trigger' }],
		edges: [],
	};

	it('announces execution:started with the engine and host modes', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(
				record(graph, {
					callerContext: { hostMode: 'webhook' },
					lifecycleEventSubscription: { kind: 'all' },
				}),
			),
		});
		const handler = makeHandler(
			executionStore,
			makeStepStore(vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }])),
			makeOrchestrationQueue(),
			lifecycleEventPublisher,
		);

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'execution:started',
			executionId: 'exec-1',
			workflowId: 'wf-1',
			mode: 'production',
			hostMode: 'webhook',
			at: expect.any(String) as string,
		});
	});

	it.each([
		['is missing', {}],
		['is null', { lifecycleEventSubscription: null }],
		['is none', { lifecycleEventSubscription: { kind: 'none' as const } }],
	])('announces nothing when the subscription %s', async (_name, overrides) => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const executionStore = makeExecutionStore({
			loadExecution: vi.fn().mockResolvedValue(record(graph, overrides)),
		});
		const queue = makeOrchestrationQueue();
		const handler = makeHandler(
			executionStore,
			makeStepStore(vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }])),
			queue,
			lifecycleEventPublisher,
		);

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
		// The run still starts.
		expect(queue.publish).toHaveBeenCalledOnce();
	});

	it('announces nothing when it loses the claim', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const executionStore = makeExecutionStore({
			transitionStatus: vi.fn().mockResolvedValue(false),
		});
		const handler = makeHandler(
			executionStore,
			makeStepStore(vi.fn().mockResolvedValue([{ id: 'step-trigger', nodeId: 'trigger' }])),
			makeOrchestrationQueue(),
			lifecycleEventPublisher,
		);

		await handler.handle({ type: 'execution:enqueued', executionId: 'exec-1' });

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});
});
