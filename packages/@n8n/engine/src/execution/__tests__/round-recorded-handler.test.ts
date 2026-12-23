import { describe, expect, it, vi } from 'vitest';

import type { WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
} from '../../lifecycle-events';
import type { OrchestrationMessage, StepMessage } from '../../queue';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';
import {
	ExecutionNotFoundError,
	type ExecutionRecord,
	type ExecutionStore,
	type ExecutionWaitSummary,
} from '../execution-store';
import { stepKeyId } from '../execution.types';
import { RoundRecordedHandler } from '../round-recorded-handler';
import {
	StepNotFoundError,
	type RoundRecord,
	type StepRecord,
	type StepStore,
} from '../step-store';

const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'T', type: 'trigger' },
		{ id: 'agent', name: 'Agent', type: 'v1-node' },
		{ id: 'tool', name: 'Tool', type: 'v1-node' },
		{ id: 'search', name: 'Search', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 }],
};

const round: RoundRecord = {
	actions: [
		{ nodeId: 'tool', inputs: { kind: 'inputItem', itemIndex: 0 }, context: null },
		{
			nodeId: 'search',
			inputs: { kind: 'inputItem', itemIndex: 1 },
			context: { id: 'b' },
		},
	],
	payload: { messages: ['hi'] },
};

const event = { type: 'round:recorded', executionId: 'exec-1', stepId: 'step-agent' } as const;

function makeExecutionStore(
	overrides: Partial<ExecutionRecord> = {},
	storeOverrides: Partial<ExecutionStore> = {},
) {
	const execution: ExecutionRecord = {
		id: 'exec-1',
		workflowId: 'wf-1',
		status: 'running',
		mode: 'production',
		workflow: {},
		triggerOutputs: null,
		callerContext: { hostMode: 'trigger' },
		responseExpectation: { kind: 'none' },
		parent: null,
		lifecycleEventSubscription: { kind: 'all' },
		finishedAt: null,
		deadline: null,
		graph: { seeded: [], ...graph },
		...overrides,
	};
	return {
		createExecution: vi.fn(),
		loadExecution: vi.fn().mockResolvedValue(execution),
		loadExecutionStatus: vi.fn(),
		loadDeadline: vi.fn().mockResolvedValue(null),
		findExecutionsPastDeadline: vi.fn().mockResolvedValue([]),
		nextDeadline: vi.fn().mockResolvedValue(null),
		transitionStatus: vi.fn(),
		finishExecution: vi.fn(),
		cancelExecution: vi.fn(),
		loadSeededOutputs: vi.fn(),
		findStaleQueuedExecutions: vi.fn(),
		renewQueuedExecution: vi.fn(),
		refreshLiveStatus: vi.fn().mockResolvedValue(undefined),
		loadLiveSubExecutionIds: vi.fn(),
		findPrunableExecutions: vi.fn(),
		findRetentionCountCutoff: vi.fn(),
		deleteEndedExecutions: vi.fn(),
		loadErrorWorkflowState: vi.fn(),
		findDueErrorWorkflows: vi.fn(),
		deferErrorWorkflow: vi.fn(),
		clearErrorWorkflowDue: vi.fn(),
		...storeOverrides,
	} satisfies ExecutionStore;
}

function makeStepStore(step: Partial<StepRecord> = {}, overrides: Partial<StepStore> = {}) {
	const record = {
		id: 'step-agent',
		executionId: 'exec-1',
		nodeId: 'agent',
		iteration: 3,
		kind: 'graph',
		status: 'waiting',
		outputs: null,
		outputSources: null,
		waitDeclaration: { round: 1 },
		resumeCause: null,
		attempt: 1,
		...step,
	} as StepRecord;
	return {
		createGraphSteps: vi.fn(),
		loadStep: vi.fn().mockResolvedValue(record),
		claimStep: vi.fn(),
		completeStep: vi.fn(),
		suspendStep: vi.fn(),
		recordRound: vi.fn(),
		hasRounds: vi.fn(),
		loadRound: vi.fn().mockResolvedValue(round),
		loadAction: vi.fn(),
		createSpawnedSteps: vi.fn().mockResolvedValue([
			{ id: 'step-s0', position: 0 },
			{ id: 'step-s1', position: 1 },
		]),
		loadRoundProgress: vi.fn(),
		loadRounds: vi.fn(),
		loadSpawnedStepOutcomes: vi.fn(),
		resumeAfterRound: vi.fn().mockResolvedValue(true),
		resumeStep: vi.fn(),
		resumeDueSteps: vi.fn(),
		nextWaitDeadline: vi.fn(),
		findStaleQueuedSteps: vi.fn(),
		renewQueuedStep: vi.fn(),
		findStaleRunningSteps: vi.fn(),
		failStaleRunningStep: vi.fn(),
		requeueStaleRunningStep: vi.fn(),
		findStaleSettledSteps: vi.fn(),
		renewSettledStep: vi.fn(),
		acknowledgeSettledStep: vi.fn(),
		findStaleRoundSteps: vi.fn(),
		renewRoundStep: vi.fn(),
		acknowledgeStartedRound: vi.fn(),
		failStep: vi.fn(),
		failWaitingStep: vi.fn(),
		scheduleRetry: vi.fn(),
		continueStep: vi.fn(),
		cancelStep: vi.fn(),
		cancelPendingSteps: vi.fn(),
		loadGraphStepsByKeys: vi.fn(),
		loadGraphStepSummariesByKeys: vi.fn(),
		loadLatestGraphStepSummaries: vi.fn(),
		loadAllGraphSteps: vi.fn(),
		loadGraphStepsByNodeIds: vi.fn(),
		loadWaitingSteps: vi.fn(),
		countFinishedGraphSteps: vi.fn(),
		loadFailedGraphSteps: vi.fn(),
		...overrides,
	} satisfies StepStore;
}

function makeHandler(stepStore: StepStore, executionStore: ExecutionStore = makeExecutionStore()) {
	const stepQueue = fakeWorkQueuePublisher<StepMessage>();
	const orchestrationQueue = fakeWorkQueuePublisher<OrchestrationMessage>();
	const lifecycleEventPublisher: LifecycleEventPublisher = { publish: vi.fn(), stop: vi.fn() };
	const handler = new RoundRecordedHandler(
		executionStore,
		stepStore,
		stepQueue,
		orchestrationQueue,
		new LifecycleEventPublisherFactory(lifecycleEventPublisher),
	);
	return { handler, stepQueue, orchestrationQueue, lifecycleEventPublisher };
}

describe('RoundRecordedHandler', () => {
	it('creates one queued spawned step for each action of the round, announces each, then acknowledges the started round', async () => {
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore();
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(stepStore.loadRound).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(executionStore.loadSeededOutputs).not.toHaveBeenCalled();
		expect(stepStore.createSpawnedSteps).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			declaringStepId: 'step-agent',
			iteration: 3,
			round: 1,
			steps: [
				{ nodeId: 'tool', status: 'queued' },
				{ nodeId: 'search', status: 'queued' },
			],
		});
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
		expect(stepQueue.publish.mock.calls).toEqual([
			[{ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s0' }],
			[{ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s1' }],
		]);
		expect(stepStore.acknowledgeStartedRound).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
		expect(stepQueue.publish.mock.invocationCallOrder[1]).toBeLessThan(
			vi.mocked(stepStore.acknowledgeStartedRound).mock.invocationCallOrder[0],
		);
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepQueue.publish.mock.invocationCallOrder[1]).toBeLessThan(
			vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0],
		);
	});

	it('creates a spawned step of a seeded node completed with the seeded pass at iteration 0, announces it with step:settled, and queues the other step', async () => {
		const seeded = [[{ json: { seeded: 1 } }]];
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore(
			{ graph: { ...graph, seeded: ['tool'] } },
			{
				loadSeededOutputs: vi
					.fn()
					.mockResolvedValue(new Map([[stepKeyId({ nodeId: 'tool', iteration: 0 }), seeded]])),
			},
		);
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(executionStore.loadSeededOutputs).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'tool', iteration: 0 },
		]);
		expect(stepStore.createSpawnedSteps).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			declaringStepId: 'step-agent',
			iteration: 3,
			round: 1,
			steps: [
				{ nodeId: 'tool', status: 'completed', outputs: seeded },
				{ nodeId: 'search', status: 'queued' },
			],
		});
		expect(orchestrationQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-s0',
		});
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-s1',
		});
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('does not refresh the execution status when every spawned step is seeded', async () => {
		const seeded = [[{ json: { seeded: 1 } }]];
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore(
			{ graph: { ...graph, seeded: ['tool', 'search'] } },
			{
				loadSeededOutputs: vi.fn().mockResolvedValue(
					new Map([
						[stepKeyId({ nodeId: 'tool', iteration: 0 }), seeded],
						[stepKeyId({ nodeId: 'search', iteration: 0 }), seeded],
					]),
				),
			},
		);
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).toHaveBeenCalledTimes(2);
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
	});

	it('throws, creating nothing, when an action targets a seeded node without a seeded pass at iteration 0', async () => {
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore(
			{ graph: { ...graph, seeded: ['tool'] } },
			{ loadSeededOutputs: vi.fn().mockResolvedValue(new Map()) },
		);
		const { handler } = makeHandler(stepStore, executionStore);

		await expect(handler.handle(event)).rejects.toThrow(
			'step step-agent of node "Agent" declared an action on seeded node "Tool", which has no seeded outputs at iteration 0',
		);

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
	});

	it.each<[string, boolean, string[]]>([
		['announces it before the status refresh when the wake succeeds', true, ['step-agent']],
		['announces nothing when another caller woke it first', false, []],
	])(
		'wakes the declaring step of a round without actions at once, and %s',
		async (_, woken, announced) => {
			const stepStore = makeStepStore(
				{},
				{
					loadRound: vi.fn().mockResolvedValue({ ...round, actions: [] }),
					resumeAfterRound: vi.fn().mockResolvedValue(woken),
				},
			);
			const executionStore = makeExecutionStore();
			const { handler, stepQueue } = makeHandler(stepStore, executionStore);

			await handler.handle(event);

			expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
			expect(stepStore.resumeAfterRound).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
			expect(stepQueue.publish.mock.calls.map(([message]) => message.stepId)).toEqual(announced);
			const refreshed = vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0];
			for (const published of stepQueue.publish.mock.invocationCallOrder) {
				expect(published).toBeLessThan(refreshed);
			}
		},
	);

	it('does not wake the declaring step of a round with actions, even when the store creates no spawned step', async () => {
		const stepStore = makeStepStore({}, { createSpawnedSteps: vi.fn().mockResolvedValue([]) });
		const executionStore = makeExecutionStore();
		const { handler, stepQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(stepStore.createSpawnedSteps).toHaveBeenCalledOnce();
		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('announces only the spawned steps that the store created', async () => {
		const stepStore = makeStepStore(
			{},
			{ createSpawnedSteps: vi.fn().mockResolvedValue([{ id: 'step-s1', position: 1 }]) },
		);
		const { handler, stepQueue } = makeHandler(stepStore);

		await handler.handle(event);

		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-s1',
		});
	});

	it('announces execution:waiting when the refresh set the execution waiting', async () => {
		const wait: ExecutionWaitSummary = {
			at: new Date('2026-12-09T10:00:00.000Z'),
			awaitsRequest: false,
			lastDeadline: null,
		};
		const stepStore = makeStepStore({}, { createSpawnedSteps: vi.fn().mockResolvedValue([]) });
		const executionStore = makeExecutionStore(
			{},
			{ refreshLiveStatus: vi.fn().mockResolvedValue(wait) },
		);
		const { handler, lifecycleEventPublisher } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'execution:waiting',
			executionId: 'exec-1',
			workflowId: 'wf-1',
			at: '2026-12-09T10:00:00.000Z',
			awaitsRequest: false,
		});
	});

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'creates, wakes, announces and refreshes nothing in a %s execution',
		async (status) => {
			const stepStore = makeStepStore();
			const executionStore = makeExecutionStore({ status });
			const { handler, stepQueue } = makeHandler(stepStore, executionStore);

			await handler.handle(event);

			expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
			expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
			expect(stepQueue.publish).not.toHaveBeenCalled();
			expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
		},
	);

	it.each<[string, Partial<StepRecord>]>([
		['no longer waits', { status: 'completed', waitDeclaration: { round: 1 } }],
		['waits on something else than a round', { waitDeclaration: { resumeBinding: 'execution' } }],
	])(
		'creates and announces nothing, and only refreshes the execution status, when the declaring step %s',
		async (_, step) => {
			const stepStore = makeStepStore(step);
			const executionStore = makeExecutionStore();
			const { handler, stepQueue } = makeHandler(stepStore, executionStore);

			await handler.handle(event);

			expect(stepStore.loadRound).not.toHaveBeenCalled();
			expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
			expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
			expect(stepQueue.publish).not.toHaveBeenCalled();
			expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
		},
	);

	it('refreshes the execution status on a repeated event after an earlier attempt woke the step and failed before its refresh', async () => {
		const stepStore = makeStepStore(
			{},
			{ loadRound: vi.fn().mockResolvedValue({ ...round, actions: [] }) },
		);
		const executionStore = makeExecutionStore(
			{},
			{ refreshLiveStatus: vi.fn().mockRejectedValueOnce(new Error('connection lost')) },
		);
		const { handler } = makeHandler(stepStore, executionStore);
		await expect(handler.handle(event)).rejects.toThrow('connection lost');
		vi.mocked(stepStore.loadStep).mockResolvedValue({
			...(await stepStore.loadStep('step-agent')),
			status: 'queued',
		});

		await handler.handle(event);

		expect(stepStore.resumeAfterRound).toHaveBeenCalledOnce();
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledTimes(2);
	});

	it('does nothing when a deletion removed the execution and its steps', async () => {
		const stepStore = makeStepStore(
			{},
			{ loadStep: vi.fn().mockRejectedValue(new StepNotFoundError('step-agent')) },
		);
		const executionStore = makeExecutionStore(
			{},
			{ loadExecution: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')) },
		);
		const { handler, stepQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});

	it('throws, creating nothing, when the step belongs to another execution', async () => {
		const stepStore = makeStepStore({ executionId: 'exec-2' });
		const { handler } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toThrow('belongs to execution exec-2');

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
	});

	it('throws, creating nothing, when the step waits on a round that does not exist', async () => {
		const stepStore = makeStepStore({}, { loadRound: vi.fn().mockResolvedValue(null) });
		const { handler, stepQueue } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toThrow(
			/^step step-agent of node "Agent" waits on round 1, which does not exist$/,
		);

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});

	it.each([
		['names no target node', { inputs: { kind: 'inputItem', itemIndex: 0 } }],
		['names an empty target node', { nodeId: '', inputs: { kind: 'inputItem', itemIndex: 0 } }],
	])('throws, creating nothing, when an action %s', async (_, action) => {
		const stepStore = makeStepStore(
			{},
			{
				loadRound: vi.fn().mockResolvedValue({
					...round,
					actions: [round.actions[0], action],
				}),
			},
		);
		const { handler } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toThrow(
			'declared action 1 of round 1 without a target node',
		);

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
	});

	it('throws, creating nothing, when an action targets a node that is not in the graph', async () => {
		const stepStore = makeStepStore(
			{},
			{
				loadRound: vi.fn().mockResolvedValue({
					...round,
					actions: [
						round.actions[0],
						{ nodeId: 'ghost', inputs: { kind: 'inputItem', itemIndex: 0 } },
					],
				}),
			},
		);
		const { handler, stepQueue } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toThrow(
			'step step-agent of node "Agent" declared action 1 of round 1 with target node "ghost", which is not in the graph',
		);

		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});
});
