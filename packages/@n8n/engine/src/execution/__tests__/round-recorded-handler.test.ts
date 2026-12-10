import { describe, expect, it, vi } from 'vitest';

import type { WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
} from '../../lifecycle-events';
import type { StepMessage } from '../../queue';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';
import {
	ExecutionNotFoundError,
	type ExecutionRecord,
	type ExecutionStore,
	type ExecutionWaitSummary,
} from '../execution-store';
import { RoundRecordedHandler } from '../round-recorded-handler';
import {
	StepNotFoundError,
	type RoundProgress,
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
		{ nodeId: 'tool', inputs: { kind: 'raw', value: [[{ json: { q: 1 } }]] }, metadata: null },
		{ nodeId: 'search', inputs: { kind: 'raw', value: [null] }, metadata: { id: 'b' } },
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
		graph: { seeded: [], ...graph },
		...overrides,
	};
	return {
		createExecution: vi.fn(),
		loadExecution: vi.fn().mockResolvedValue(execution),
		loadExecutionStatus: vi.fn(),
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
		loadRoundProgress: vi
			.fn()
			.mockResolvedValue({ actionCount: 2, settledCount: 0, spawnedCount: 0 }),
		loadRoundSummaries: vi.fn(),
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
		failStep: vi.fn(),
		failWaitingStep: vi.fn(),
		cancelStep: vi.fn(),
		cancelPendingSteps: vi.fn(),
		loadGraphStepsByKeys: vi.fn(),
		loadGraphStepSummariesByKeys: vi.fn(),
		loadLatestGraphStepSummaries: vi.fn(),
		loadAllGraphSteps: vi.fn(),
		loadGraphStepsByNodeIds: vi.fn(),
		loadWaitingSteps: vi.fn(),
		countSettledGraphSteps: vi.fn(),
		hasFailedGraphSteps: vi.fn(),
		loadFailedGraphSteps: vi.fn(),
		...overrides,
	} satisfies StepStore;
}

function makeHandler(stepStore: StepStore, executionStore: ExecutionStore = makeExecutionStore()) {
	const stepQueue = fakeWorkQueuePublisher<StepMessage>();
	const lifecycleEventPublisher: LifecycleEventPublisher = { publish: vi.fn(), stop: vi.fn() };
	const handler = new RoundRecordedHandler(
		executionStore,
		stepStore,
		stepQueue,
		new LifecycleEventPublisherFactory(lifecycleEventPublisher),
	);
	return { handler, stepQueue, lifecycleEventPublisher };
}

describe('RoundRecordedHandler', () => {
	it('creates one queued spawned step for each action of the round and announces each', async () => {
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore();
		const { handler, stepQueue } = makeHandler(stepStore, executionStore);

		await handler.handle(event);

		expect(stepStore.loadRound).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
		expect(stepStore.createSpawnedSteps).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			declaringStepId: 'step-agent',
			iteration: 3,
			round: 1,
			nodeIds: ['tool', 'search'],
		});
		expect(stepQueue.publish.mock.calls).toEqual([
			[{ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s0' }],
			[{ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s1' }],
		]);
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepQueue.publish.mock.invocationCallOrder[1]).toBeLessThan(
			vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0],
		);
	});

	it.each<[string, RoundProgress, boolean, boolean, string[]]>([
		[
			'the spawned steps when none exists',
			{ actionCount: 2, settledCount: 0, spawnedCount: 0 },
			true,
			true,
			['step-s0', 'step-s1'],
		],
		[
			'nothing when one action is not settled',
			{ actionCount: 2, settledCount: 1, spawnedCount: 2 },
			false,
			true,
			[],
		],
		[
			'the declaring step when every action settled',
			{ actionCount: 2, settledCount: 2, spawnedCount: 2 },
			false,
			true,
			['step-agent'],
		],
		[
			'nothing when every action settled but the step no longer waits on the round',
			{ actionCount: 2, settledCount: 2, spawnedCount: 2 },
			false,
			false,
			[],
		],
		[
			'the declaring step at once for a round without actions',
			{ actionCount: 0, settledCount: 0, spawnedCount: 0 },
			false,
			true,
			['step-agent'],
		],
	])(
		'announces %s, all before the status refresh',
		async (_, progress, creates, woken, announced) => {
			const stepStore = makeStepStore(
				{},
				{
					loadRoundProgress: vi.fn().mockResolvedValue(progress),
					resumeAfterRound: vi.fn().mockResolvedValue(woken),
				},
			);
			const executionStore = makeExecutionStore();
			const { handler, stepQueue } = makeHandler(stepStore, executionStore);

			await handler.handle(event);

			expect(stepStore.loadRoundProgress).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
			expect(stepStore.loadRound).toHaveBeenCalledTimes(creates ? 1 : 0);
			expect(stepStore.createSpawnedSteps).toHaveBeenCalledTimes(creates ? 1 : 0);
			if (progress.settledCount === progress.actionCount) {
				expect(stepStore.resumeAfterRound).toHaveBeenCalledExactlyOnceWith('step-agent', 1);
			} else {
				expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
			}
			expect(stepQueue.publish.mock.calls.map(([message]) => message.stepId)).toEqual(announced);
			const refreshed = vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0];
			for (const published of stepQueue.publish.mock.invocationCallOrder) {
				expect(published).toBeLessThan(refreshed);
			}
		},
	);

	it('announces only the spawned steps that the store created', async () => {
		const stepStore = makeStepStore(
			{},
			{
				loadRoundProgress: vi
					.fn()
					.mockResolvedValue({ actionCount: 2, spawnedCount: 1, settledCount: 0 }),
				createSpawnedSteps: vi.fn().mockResolvedValue([{ id: 'step-s1', position: 1 }]),
			},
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
		const stepStore = makeStepStore(
			{},
			{
				loadRoundProgress: vi
					.fn()
					.mockResolvedValue({ actionCount: 2, spawnedCount: 2, settledCount: 0 }),
			},
		);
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
		'creates no spawned step in a %s execution',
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
		'creates no spawned step, and only refreshes the execution status, when the declaring step %s',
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

	it.each<[string, Partial<StepStore>]>([
		['loadRoundProgress', { loadRoundProgress: vi.fn().mockResolvedValue(null) }],
		['loadRound', { loadRound: vi.fn().mockResolvedValue(null) }],
	])(
		'throws, creating nothing, when %s finds no round that the step waits on',
		async (_, store) => {
			const stepStore = makeStepStore({}, store);
			const { handler, stepQueue } = makeHandler(stepStore);

			await expect(handler.handle(event)).rejects.toThrow(
				'step step-agent of node "Agent" waits on round 1, which does not exist',
			);

			expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
			expect(stepQueue.publish).not.toHaveBeenCalled();
		},
	);

	it.each([
		['names no target node', { inputs: { kind: 'raw', value: [] } }],
		['names an empty target node', { nodeId: '', inputs: { kind: 'raw', value: [] } }],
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
					actions: [round.actions[0], { nodeId: 'ghost', inputs: { kind: 'raw', value: [] } }],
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
