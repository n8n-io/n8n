import { describe, expect, it, vi } from 'vitest';

import type { StoredWorkflowGraph, WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
} from '../../lifecycle-events';
import type { EngineLogger } from '../../logging';
import type { OrchestrationMessage, StepMessage, WorkQueuePublisher } from '../../queue';
import type { ExecutionResponseSender } from '../../response-channel';
import type { CancelExecutionService } from '../cancel-execution.service';
import type { ErrorWorkflowStarter } from '../error-workflow-starter';
import {
	ExecutionNotFoundError,
	type ExecutionRecord,
	type ExecutionStore,
	type ExecutionWaitSummary,
} from '../execution-store';
import { stepKeyId, type StepKey, type StepSlots, type StepStatus } from '../execution.types';
import { neverRetry, type RetryDecision } from '../retry-decision';
import { StepSettledHandler } from '../step-settled-handler';
import {
	StepNotFoundError,
	type NewStepRecord,
	type StepRecord,
	type StepStore,
	type StepSummary,
} from '../step-store';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

/**
 * trigger -> a -> {b (out 0), c (out 1)} -> m. So `a` fans out across two output
 * slots, `m` fans in behind both `b` and `c`, and `m` is terminal. Five
 * reachable nodes in total, which the finish tests count against.
 */
const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'T', type: 'trigger' },
		{ id: 'a', name: 'A', type: 'v1-node' },
		{ id: 'b', name: 'B', type: 'v1-node' },
		{ id: 'c', name: 'C', type: 'v1-node' },
		{ id: 'm', name: 'M', type: 'v1-node' },
	],
	edges: [
		{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
		{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
		{ from: 'a', to: 'c', outputIndex: 1, inputIndex: 0 },
		{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 0 },
		{ from: 'c', to: 'm', outputIndex: 0, inputIndex: 1 },
	],
};

function summary(
	nodeId: string,
	status: StepStatus,
	filledOutputSlots: boolean[] = [],
): StepSummary {
	return { id: `step-${nodeId}`, nodeId, iteration: 0, status, filledOutputSlots };
}

/** Both of a's output slots fired, so both branches are live by default. */
const defaultSummaries = [
	summary('trigger', 'completed', [true]),
	summary('a', 'completed', [true, true]),
];

function makeExecutionStore(
	overrides: Partial<Omit<ExecutionRecord, 'graph'>> & { graph?: WorkflowGraph } = {},
	storeOverrides: Partial<ExecutionStore> = {},
): ExecutionStore {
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
		...overrides,
		graph: { seeded: [], ...(overrides.graph ?? graph) },
	};
	return {
		createExecution: vi.fn(),
		loadExecution: vi.fn().mockResolvedValue(execution),
		loadExecutionStatus: vi.fn(),
		transitionStatus: vi.fn().mockResolvedValue(true),
		finishExecution: vi
			.fn()
			.mockResolvedValue({ finishedAt: new Date('2026-09-30T08:00:00.000Z') }),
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
		...storeOverrides,
	};
}

function makeStepStore(
	step: Partial<StepRecord> = {},
	overrides: Partial<StepStore> = {},
	summaries: StepSummary[] = defaultSummaries,
) {
	const record = {
		id: 'step-a',
		executionId: 'exec-1',
		nodeId: 'a',
		iteration: 0,
		kind: 'graph',
		status: 'completed',
		outputs: null,
		outputSources: null,
		waitDeclaration: null,
		resumeCause: null,
		attempt: 1,
		...step,
	} as StepRecord;
	const summariesByKey = Object.fromEntries(summaries.map((s) => [stepKeyId(s), s]));
	return {
		// ids derived from the node, so assertions can name the step they expect
		createGraphSteps: vi.fn().mockImplementation(async (_: string, records: NewStepRecord[]) => {
			await Promise.resolve();
			return records.map(({ nodeId, iteration }) => ({ id: `step-${nodeId}`, nodeId, iteration }));
		}),
		loadStep: vi.fn().mockResolvedValue(record),
		claimStep: vi.fn(),
		completeStep: vi.fn(),
		suspendStep: vi.fn(),
		resumeStep: vi.fn().mockResolvedValue(true),
		resumeDueSteps: vi.fn().mockResolvedValue([]),
		nextWaitDeadline: vi.fn().mockResolvedValue(null),
		findStaleQueuedSteps: vi.fn().mockResolvedValue([]),
		renewQueuedStep: vi.fn(),
		findStaleRunningSteps: vi.fn().mockResolvedValue([]),
		failStaleRunningStep: vi.fn(),
		requeueStaleRunningStep: vi.fn(),
		findStaleSettledSteps: vi.fn().mockResolvedValue([]),
		renewSettledStep: vi.fn(),
		acknowledgeSettledStep: vi.fn().mockResolvedValue(undefined),
		failStep: vi.fn(),
		failWaitingStep: vi.fn(),
		scheduleRetry: vi.fn().mockResolvedValue(true),
		continueStep: vi.fn().mockResolvedValue(true),
		recordRound: vi.fn(),
		hasRounds: vi.fn(),
		loadRound: vi.fn(),
		loadAction: vi.fn(),
		createSpawnedSteps: vi.fn(),
		loadRoundProgress: vi.fn(),
		loadRounds: vi.fn(),
		loadSpawnedStepOutcomes: vi.fn(),
		resumeAfterRound: vi.fn().mockResolvedValue(true),
		cancelStep: vi.fn(),
		cancelPendingSteps: vi.fn(),
		// like the store: only requested keys that have rows appear
		loadGraphStepSummariesByKeys: vi.fn().mockImplementation(async (_: string, keys: StepKey[]) => {
			await Promise.resolve();
			return Object.fromEntries(
				keys
					.map(stepKeyId)
					.filter((key) => summariesByKey[key])
					.map((key) => [key, summariesByKey[key]]),
			);
		}),
		loadGraphStepsByKeys: vi.fn().mockResolvedValue({}),
		loadLatestGraphStepSummaries: vi.fn().mockResolvedValue({}),
		loadAllGraphSteps: vi.fn().mockResolvedValue([]),
		loadGraphStepsByNodeIds: vi.fn().mockResolvedValue([]),
		loadWaitingSteps: vi.fn().mockResolvedValue([]),
		// far from settled, so finish tests opt in explicitly
		countFinishedGraphSteps: vi.fn().mockResolvedValue(0),
		loadFailedGraphSteps: vi.fn().mockResolvedValue([]),
		...overrides,
	} satisfies StepStore;
}

function makeStepQueue(): WorkQueuePublisher<StepMessage> {
	return fakeWorkQueuePublisher();
}

function makeOrchestrationQueue(): WorkQueuePublisher<OrchestrationMessage> {
	return fakeWorkQueuePublisher();
}

/** A publisher fake; tests that care assert on `publish`. */
function makeLifecycleEventPublisher(): LifecycleEventPublisher {
	return { publish: vi.fn(), stop: vi.fn() };
}

/** A logger fake; tests that care assert on `warn`. */
function makeLogger(): EngineLogger {
	return { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
}

/** A response sender fake; tests that care assert on `send`. */
function makeResponseSender() {
	return { send: vi.fn() } as unknown as ExecutionResponseSender;
}

/** The methods of the cancel service the handler calls; a stub stands in for the class. */
type ExecutionCanceller = Pick<CancelExecutionService, 'cancel' | 'cancelSubExecutions'>;

function makeHandler(
	stepStore: StepStore,
	{
		executionStore = makeExecutionStore(),
		stepQueue = makeStepQueue(),
		orchestrationQueue = makeOrchestrationQueue(),
		lifecycleEventPublisher = makeLifecycleEventPublisher(),
		responseSender = makeResponseSender(),
		executionCanceller = { cancel: vi.fn(), cancelSubExecutions: vi.fn() } as ExecutionCanceller,
		logger = makeLogger(),
		errorWorkflowStarter = { startAfterFailure: vi.fn() } as Pick<
			ErrorWorkflowStarter,
			'startAfterFailure'
		>,
		decideRetry = neverRetry,
		onRetryScheduled = vi.fn(),
	} = {},
) {
	const lifecycleEventPublisherFactory = new LifecycleEventPublisherFactory(
		lifecycleEventPublisher,
	);
	return {
		handler: new StepSettledHandler(
			executionStore,
			stepStore,
			stepQueue,
			orchestrationQueue,
			lifecycleEventPublisherFactory,
			responseSender,
			executionCanceller as CancelExecutionService,
			logger,
			errorWorkflowStarter as ErrorWorkflowStarter,
			decideRetry,
			onRetryScheduled,
		),
		executionStore,
		stepQueue,
		orchestrationQueue,
		lifecycleEventPublisher,
		responseSender,
		executionCanceller,
		logger,
		errorWorkflowStarter,
		onRetryScheduled,
	};
}

const event = { type: 'step:settled', executionId: 'exec-1', stepId: 'step-a' } as const;

class StepLoadError extends Error {}
class ExecutionLoadError extends Error {}

describe('StepSettledHandler', () => {
	it('plans every live successor in one batch and publishes step:ready for each', async () => {
		const stepStore = makeStepStore();
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore);

		await handler.handle(event);

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'b', iteration: 0, status: 'queued' },
			{ nodeId: 'c', iteration: 0, status: 'queued' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledTimes(2);
		expect(stepQueue.publish).toHaveBeenCalledWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-b',
		});
		expect(stepQueue.publish).toHaveBeenCalledWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-c',
		});
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
	});

	describe('a seeded successor', () => {
		/** The same graph, with b's outputs supplied by the caller. */
		const seededGraph: StoredWorkflowGraph = { ...graph, seeded: ['b'] };
		const seededOutputs = [[{ json: { seeded: true } }]];
		const executionStore = () =>
			makeExecutionStore(
				{ graph: seededGraph },
				{
					loadSeededOutputs: vi
						.fn()
						.mockResolvedValue(
							new Map([[stepKeyId({ nodeId: 'b', iteration: 0 }), seededOutputs]]),
						),
				},
			);

		it('is recorded completed with its outputs and announced settled, while the rest is queued', async () => {
			const stepStore = makeStepStore();
			const {
				handler,
				stepQueue,
				orchestrationQueue,
				executionStore: store,
			} = makeHandler(stepStore, { executionStore: executionStore() });

			await handler.handle(event);

			expect(store.loadSeededOutputs).toHaveBeenCalledExactlyOnceWith('exec-1', [
				{ nodeId: 'b', iteration: 0 },
			]);
			expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
				{ nodeId: 'c', iteration: 0, status: 'queued' },
				{ nodeId: 'b', iteration: 0, status: 'completed', outputs: seededOutputs },
			]);
			expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
				type: 'step:ready',
				executionId: 'exec-1',
				stepId: 'step-c',
			});
			expect(orchestrationQueue.publish).toHaveBeenCalledExactlyOnceWith({
				type: 'step:settled',
				executionId: 'exec-1',
				stepId: 'step-b',
			});
		});

		it('is skipped like any other node when its inputs are dead, its outputs unused', async () => {
			// a's slot 0 did not fire, and only that slot feeds b.
			const stepStore = makeStepStore({}, {}, [
				summary('trigger', 'completed', [true]),
				summary('a', 'completed', [false, true]),
			]);
			const { handler, executionStore: store } = makeHandler(stepStore, {
				executionStore: executionStore(),
			});

			await handler.handle(event);

			expect(store.loadSeededOutputs).toHaveBeenCalledExactlyOnceWith('exec-1', []);
			expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
				{ nodeId: 'c', iteration: 0, status: 'queued' },
				{ nodeId: 'b', iteration: 0, status: 'skipped' },
			]);
		});

		it('fails loudly when the marked node has no stored outputs', async () => {
			const stepStore = makeStepStore();
			const { handler } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({ graph: seededGraph }),
			});

			await expect(handler.handle(event)).rejects.toMatchObject({ name: 'UnexpectedError' });
			expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		});
	});

	it("plans the trigger's successors like any other node's", async () => {
		// execution start only announces the trigger's settlement; the first
		// steps are planned here, through the same rules as the rest
		const stepStore = makeStepStore({ id: 'step-trigger', nodeId: 'trigger' }, {}, [
			summary('trigger', 'completed', [true]),
		]);
		const { handler, stepQueue } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-trigger' });

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'a', iteration: 0, status: 'queued' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('plans successors while another step has failed, and leaves the failure to its own handler', async () => {
		// b failed, but settled(c) is handled first. Only b's handler ends the
		// execution, so c's handler plans as usual.
		const stepStore = makeStepStore({ id: 'step-c', nodeId: 'c' }, {}, [
			...defaultSummaries,
			summary('b', 'failed'),
			summary('c', 'completed', [true]),
		]);
		const { handler, executionStore, stepQueue } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-c' });

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'm', iteration: 0, status: 'queued' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:ready', stepId: 'step-m' }),
		);
		expect(executionStore.finishExecution).not.toHaveBeenCalledWith('exec-1', 'failed');
		expect(stepStore.cancelPendingSteps).not.toHaveBeenCalled();
	});

	it('loads the decision rows in one query: the settled row, the successors, and what they read', async () => {
		const stepStore = makeStepStore({ id: 'step-b', nodeId: 'b' }, {}, [
			...defaultSummaries,
			summary('b', 'completed', [true]),
		]);
		const { handler } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-b' });

		// b's only successor is m; m reads from both b and c
		expect(stepStore.loadGraphStepSummariesByKeys).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'b', iteration: 0 },
			{ nodeId: 'm', iteration: 0 },
			{ nodeId: 'c', iteration: 0 },
		]);
	});

	it('skips a dead branch and announces its settlement', async () => {
		// a fired only output slot 0: b is live, c is dead. The skip is a
		// settlement, so it is announced on the orchestration queue — its own
		// handler decides the next hop (the cascade is the event loop).
		const stepStore = makeStepStore({}, {}, [
			summary('trigger', 'completed', [true]),
			summary('a', 'completed', [true, false]),
		]);
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore);

		await handler.handle(event);

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'b', iteration: 0, status: 'queued' },
			{ nodeId: 'c', iteration: 0, status: 'skipped' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-b',
		});
		expect(orchestrationQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-c',
		});
	});

	it("plans a skipped step's successors like a completed step's", async () => {
		// c was skipped; its settlement event arrives. m is now decidable: b's
		// edge is live, c's is dead — m runs on the live data.
		const stepStore = makeStepStore({ id: 'step-c', nodeId: 'c', status: 'skipped' }, {}, [
			summary('trigger', 'completed', [true]),
			summary('a', 'completed', [true, false]),
			summary('b', 'completed', [true]),
			summary('c', 'skipped'),
		]);
		const { handler, stepQueue } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-c' });

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'm', iteration: 0, status: 'queued' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-1',
			stepId: 'step-m',
		});
	});

	it('announces only the rows the insert actually created', async () => {
		// Another planner won both rows: RETURNING is empty, so nothing is
		// announced here — the winner announces, and lost announcements are
		// reconciliation's job (CAT-2938).
		const stepStore = makeStepStore({}, { createGraphSteps: vi.fn().mockResolvedValue([]) }, [
			summary('trigger', 'completed', [true]),
			summary('a', 'completed', [true, false]),
		]);
		const { handler, stepQueue, orchestrationQueue, executionStore } = makeHandler(stepStore);

		await handler.handle(event);

		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
		// nothing queued by us and the count says work remains -> no finish
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	const notPlanned: Array<{
		reason: string;
		stepId: string;
		step: Partial<StepRecord>;
		summaries: StepSummary[];
	}> = [
		{
			reason: 'a successor still has an unsettled predecessor',
			stepId: 'step-b',
			step: { id: 'step-b', nodeId: 'b' },
			// m sits behind b and c; c is still running
			summaries: [...defaultSummaries, summary('b', 'completed', [true]), summary('c', 'running')],
		},
		{
			reason: "a successor's predecessor has no row at all",
			stepId: 'step-b',
			step: { id: 'step-b', nodeId: 'b' },
			summaries: [...defaultSummaries, summary('b', 'completed', [true])],
		},
		{
			reason: 'the settled node has no successors',
			stepId: 'step-m',
			step: { id: 'step-m', nodeId: 'm' },
			summaries: defaultSummaries,
		},
		{
			reason: 'every successor already has a row (duplicate delivery)',
			stepId: 'step-a',
			step: {},
			summaries: [...defaultSummaries, summary('b', 'queued'), summary('c', 'queued')],
		},
	];

	it.each(notPlanned)('plans nothing when $reason', async ({ stepId, step, summaries }) => {
		const stepStore = makeStepStore(step, {}, summaries);
		const { handler, stepQueue, orchestrationQueue } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId });

		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
	});

	it('rejects an event whose step belongs to another execution', async () => {
		const stepStore = makeStepStore({ executionId: 'exec-2' });
		const { handler, stepQueue, executionStore } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toMatchObject({
			name: 'UnexpectedError',
			message: expect.stringContaining('belongs to execution exec-2') as string,
		});

		// Node ids are workflow-scoped, so 'a' resolves against exec-1's graph too:
		// unguarded, a sibling execution's step would plan and announce real work here.
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	it.each([
		{
			detail: 'its step rows are gone with it',
			stepOverrides: { loadStep: vi.fn().mockRejectedValue(new StepNotFoundError('step-a')) },
		},
		{ detail: 'the step was read before the deletion', stepOverrides: {} },
	])(
		'does nothing when the execution of the event has no row and $detail',
		async ({ stepOverrides }) => {
			const stepStore = makeStepStore({}, stepOverrides);
			const executionStore = makeExecutionStore(
				{},
				{ loadExecution: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')) },
			);
			const { handler, stepQueue, orchestrationQueue, lifecycleEventPublisher, responseSender } =
				makeHandler(stepStore, { executionStore });

			await expect(handler.handle(event)).resolves.toBeUndefined();

			expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
			expect(stepQueue.publish).not.toHaveBeenCalled();
			expect(orchestrationQueue.publish).not.toHaveBeenCalled();
			expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
			expect(responseSender.send).not.toHaveBeenCalled();
			expect(executionStore.finishExecution).not.toHaveBeenCalled();
			expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
		},
	);

	it('does nothing when the execution is deleted after it is read and before its step is read', async () => {
		const stepStore = makeStepStore(
			{},
			{ loadStep: vi.fn().mockRejectedValue(new StepNotFoundError('step-a')) },
		);
		const execution = await makeExecutionStore().loadExecution('exec-1');
		const executionStore = makeExecutionStore(
			{},
			{
				loadExecution: vi
					.fn()
					.mockResolvedValueOnce(execution)
					.mockRejectedValueOnce(new ExecutionNotFoundError('exec-1')),
			},
		);
		const { handler, stepQueue, orchestrationQueue, lifecycleEventPublisher, responseSender } =
			makeHandler(stepStore, { executionStore });

		await expect(handler.handle(event)).resolves.toBeUndefined();

		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
		expect(responseSender.send).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
	});

	it.each([
		{
			reason: 'the missing execution is another one',
			step: {},
			stepOverrides: {},
			executionOverrides: {
				loadExecution: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-2')),
			},
			error: ExecutionNotFoundError,
		},
		{
			reason: 'the execution has no row and the step belongs to another execution',
			step: { executionId: 'exec-other' },
			stepOverrides: {},
			executionOverrides: {
				loadExecution: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')),
			},
			error: ExecutionNotFoundError,
		},
		{
			reason: 'the execution has no row and the step load fails for another reason',
			step: {},
			stepOverrides: { loadStep: vi.fn().mockRejectedValue(new StepLoadError('connection lost')) },
			executionOverrides: {
				loadExecution: vi.fn().mockRejectedValue(new ExecutionNotFoundError('exec-1')),
			},
			error: StepLoadError,
		},
		{
			reason: 'the execution load fails for another reason',
			step: {},
			stepOverrides: {},
			executionOverrides: {
				loadExecution: vi.fn().mockRejectedValue(new ExecutionLoadError('connection lost')),
			},
			error: ExecutionLoadError,
		},
		{
			reason: 'only the step has no row',
			step: {},
			stepOverrides: { loadStep: vi.fn().mockRejectedValue(new StepNotFoundError('step-a')) },
			executionOverrides: {},
			error: StepNotFoundError,
		},
	])('rejects when $reason', async ({ step, stepOverrides, executionOverrides, error }) => {
		const stepStore = makeStepStore(step, stepOverrides);
		const executionStore = makeExecutionStore({}, executionOverrides);
		const { handler } = makeHandler(stepStore, { executionStore });

		await expect(handler.handle(event)).rejects.toBeInstanceOf(error);
	});

	it('rejects an event whose step references a node absent from the graph', async () => {
		const stepStore = makeStepStore({ nodeId: 'ghost' });
		const { handler, stepQueue, executionStore } = makeHandler(stepStore);

		await expect(handler.handle(event)).rejects.toMatchObject({
			name: 'UnexpectedError',
			message: expect.stringContaining('absent from the execution graph') as string,
		});

		// Unguarded, an unknown node has no successors, so this would silently
		// finish the execution on a corrupted row.
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	it('finishes the execution once every reachable node has settled', async () => {
		// 'm' is terminal; with its row settled all five reachable nodes are done
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
		);
		const { handler, executionStore } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(stepStore.countFinishedGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(executionStore.finishExecution).toHaveBeenCalledWith('exec-1', 'completed');
	});

	it('leaves the execution running while any reachable node is unsettled', async () => {
		// four of five settled: a dead-branch cascade or a running step remains
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(4) },
		);
		const { handler, executionStore } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	it('fails the execution and cancels queued steps the moment a step fails', async () => {
		const stepStore = makeStepStore({ status: 'failed' });
		const { handler, stepQueue, executionStore } = makeHandler(stepStore);

		await handler.handle(event);

		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
		expect(stepStore.cancelPendingSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(stepStore.countFinishedGraphSteps).not.toHaveBeenCalled();
	});

	it('starts the error workflow last, after the sub-executions are cancelled', async () => {
		const stepStore = makeStepStore({ status: 'failed' });
		const { handler, executionCanceller, errorWorkflowStarter } = makeHandler(stepStore, {
			executionStore: makeExecutionStore(
				{},
				{ finishExecution: vi.fn().mockResolvedValue({ finishedAt: new Date() }) },
			),
		});

		await handler.handle(event);

		expect(errorWorkflowStarter.startAfterFailure).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(
			vi.mocked(executionCanceller.cancelSubExecutions).mock.invocationCallOrder[0],
		).toBeLessThan(vi.mocked(errorWorkflowStarter.startAfterFailure).mock.invocationCallOrder[0]);
	});

	it('starts no error workflow when another worker won the failure write', async () => {
		const stepStore = makeStepStore({ status: 'failed' });
		const { handler, errorWorkflowStarter } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({}, { finishExecution: vi.fn().mockResolvedValue(null) }),
		});

		await handler.handle(event);

		expect(errorWorkflowStarter.startAfterFailure).not.toHaveBeenCalled();
	});

	it('cancels queued steps again on a redelivered failure event', async () => {
		// finishExecution false = the execution was already marked failed
		const stepStore = makeStepStore({ status: 'failed' });
		const executionStore = makeExecutionStore(
			{},
			{ finishExecution: vi.fn().mockResolvedValue(null) },
		);
		const { handler } = makeHandler(stepStore, { executionStore });

		await handler.handle(event);

		expect(stepStore.cancelPendingSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('plans nothing more once the execution is finished', async () => {
		const stepStore = makeStepStore();
		const executionStore = makeExecutionStore({ status: 'failed' });
		const { handler, stepQueue } = makeHandler(stepStore, { executionStore });

		await handler.handle(event);

		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	it('reads the execution status off the steps again after every settlement', async () => {
		const stepStore = makeStepStore();
		const { handler, executionStore } = makeHandler(stepStore);

		await handler.handle(event);

		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	describe('acknowledgement of the settled step', () => {
		it('acknowledges the step after the last write of the settlement', async () => {
			const stepStore = makeStepStore();
			const { handler, executionStore } = makeHandler(stepStore);

			await handler.handle(event);

			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-a');
			expect(vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(stepStore.acknowledgeSettledStep).mock.invocationCallOrder[0],
			);
		});

		it('acknowledges a failed step after it failed the execution', async () => {
			const stepStore = makeStepStore({ status: 'failed' });
			const { handler } = makeHandler(stepStore);

			await handler.handle(event);

			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-a');
			expect(vi.mocked(stepStore.cancelPendingSteps).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(stepStore.acknowledgeSettledStep).mock.invocationCallOrder[0],
			);
		});

		it('acknowledges a step of an execution that already ended', async () => {
			const stepStore = makeStepStore();
			const { handler } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({ status: 'cancelled' }),
			});

			await handler.handle(event);

			expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-a');
		});

		it('does not wait for the acknowledgement', async () => {
			const stepStore = makeStepStore(
				{},
				// Never settles, so `handle` can only return if it does not wait.
				{ acknowledgeSettledStep: vi.fn().mockReturnValue(new Promise<void>(() => {})) },
			);
			const { handler } = makeHandler(stepStore);

			await expect(handler.handle(event)).resolves.toBeUndefined();

			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-a');
		});

		it('logs a warning and does not throw when the acknowledgement fails', async () => {
			const error = new Error('db down');
			const stepStore = makeStepStore(
				{},
				{ acknowledgeSettledStep: vi.fn().mockRejectedValue(error) },
			);
			const { handler, logger } = makeHandler(stepStore);

			await expect(handler.handle(event)).resolves.toBeUndefined();

			await vi.waitFor(() =>
				expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
					'Acknowledgement of a settled step failed',
					{ executionId: 'exec-1', stepId: 'step-a', error },
				),
			);
		});

		it('does not acknowledge the step when the settlement throws', async () => {
			const stepStore = makeStepStore(
				{},
				{ createGraphSteps: vi.fn().mockRejectedValue(new Error('db down')) },
			);
			const { handler } = makeHandler(stepStore);

			await expect(handler.handle(event)).rejects.toThrow('db down');

			expect(stepStore.acknowledgeSettledStep).not.toHaveBeenCalled();
		});

		it('does not acknowledge a step that the event does not match', async () => {
			const stepStore = makeStepStore({ executionId: 'exec-2' });
			const { handler } = makeHandler(stepStore);

			await expect(handler.handle(event)).rejects.toMatchObject({ name: 'UnexpectedError' });

			expect(stepStore.acknowledgeSettledStep).not.toHaveBeenCalled();
		});
	});

	it.each<[string, ExecutionWaitSummary | undefined, unknown[]]>([
		[
			'changed the status to waiting',
			{
				at: new Date('2026-11-24T10:00:00.000Z'),
				awaitsRequest: false,
				lastDeadline: new Date('2026-11-25T10:00:00.000Z'),
			},
			[
				{
					type: 'execution:waiting',
					executionId: 'exec-1',
					workflowId: 'wf-1',
					at: '2026-11-24T10:00:00.000Z',
					awaitsRequest: false,
					lastDeadline: '2026-11-25T10:00:00.000Z',
				},
			],
		],
		['changed nothing', undefined, []],
	])(
		'announces execution:waiting after a settlement only when the refresh %s',
		async (_name, wait, expected) => {
			// `m` is terminal and the execution owes more steps, so nothing else is announced.
			const stepStore = makeStepStore({ id: 'step-m', nodeId: 'm' });
			const executionStore = makeExecutionStore(
				{},
				{ refreshLiveStatus: vi.fn().mockResolvedValue(wait) },
			);
			const { handler, lifecycleEventPublisher } = makeHandler(stepStore, { executionStore });

			await handler.handle({ ...event, stepId: 'step-m' });

			const published = vi.mocked(lifecycleEventPublisher.publish).mock.calls;
			expect(published.map(([update]) => update)).toEqual(expected);
		},
	);

	it('plans successors for a waiting execution', async () => {
		const stepStore = makeStepStore();
		const { handler, stepQueue } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ status: 'waiting' }),
		});

		await handler.handle(event);

		expect(stepStore.createGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'b', iteration: 0, status: 'queued' },
			{ nodeId: 'c', iteration: 0, status: 'queued' },
		]);
		expect(stepQueue.publish).toHaveBeenCalledTimes(2);
	});

	it('does not test for completion when it just queued work', async () => {
		const stepStore = makeStepStore();
		const { handler, executionStore } = makeHandler(stepStore);

		await handler.handle(event);

		// 'a' fanned out to b and c, so the execution is provably unfinished
		expect(stepStore.countFinishedGraphSteps).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});
});

describe('StepSettledHandler deadline', () => {
	const past = new Date('2000-01-01T00:00:00.000Z');
	const future = new Date('2099-01-01T00:00:00.000Z');

	it('cancels the execution and plans no next step when a step completes after the deadline', async () => {
		const stepStore = makeStepStore();
		const { handler, executionCanceller, executionStore, stepQueue, orchestrationQueue } =
			makeHandler(stepStore, { executionStore: makeExecutionStore({ deadline: past }) });

		await handler.handle(event);

		expect(executionCanceller.cancel).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
		expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-a');
	});

	it('cancels the execution instead of completing it when the last step completes after the deadline', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
		);
		const { handler, executionCanceller, executionStore } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ deadline: past }),
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executionCanceller.cancel).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
	});

	it('cancels a waiting execution when a step settles after the deadline', async () => {
		const stepStore = makeStepStore();
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ status: 'waiting', deadline: past }),
		});

		await handler.handle(event);

		expect(executionCanceller.cancel).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
	});

	it('cancels the execution and wakes no declaring step when a spawned step settles after the deadline', async () => {
		const stepStore = makeStepStore({
			id: 'step-s',
			nodeId: 'b',
			kind: 'spawned',
			declaringStepId: 'step-a',
			round: 0,
			position: 0,
		});
		const { handler, executionCanceller, stepQueue } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ deadline: past }),
		});

		await handler.handle({ ...event, stepId: 'step-s' });

		expect(executionCanceller.cancel).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepStore.loadRoundProgress).not.toHaveBeenCalled();
		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});

	it.each(['graph', 'spawned'] as const)(
		'cancels the execution instead of failing it when a failed %s step settles after the deadline',
		async (kind) => {
			const stepStore = makeStepStore({
				status: 'failed',
				error: { name: 'Error', message: 'boom' },
				...(kind === 'spawned'
					? { id: 'step-s', nodeId: 'b', kind, declaringStepId: 'step-a', round: 0, position: 0 }
					: {}),
			});
			const {
				handler,
				executionCanceller,
				executionStore,
				errorWorkflowStarter,
				lifecycleEventPublisher,
			} = makeHandler(stepStore, { executionStore: makeExecutionStore({ deadline: past }) });

			await handler.handle(event);

			expect(executionCanceller.cancel).toHaveBeenCalledExactlyOnceWith('exec-1');
			expect(executionStore.finishExecution).not.toHaveBeenCalled();
			expect(errorWorkflowStarter.startAfterFailure).not.toHaveBeenCalled();
			expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
			// The step failure is still announced, as when the sweep cancels first.
			const announced = vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e.type);
			expect(announced).toEqual(['step:failed']);
		},
	);

	it('fails the execution as usual when a failed step settles before the deadline', async () => {
		const stepStore = makeStepStore({ status: 'failed' });
		const { handler, executionCanceller, executionStore } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ deadline: future }),
		});

		await handler.handle(event);

		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
		expect(executionCanceller.cancel).not.toHaveBeenCalled();
	});

	it('cancels pending steps again and does not cancel when a failed step of an ended execution settles after the deadline', async () => {
		const stepStore = makeStepStore({ status: 'failed' });
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore(
				{ status: 'failed', deadline: past },
				{ finishExecution: vi.fn().mockResolvedValue(null) },
			),
		});

		await handler.handle(event);

		expect(stepStore.cancelPendingSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(executionCanceller.cancel).not.toHaveBeenCalled();
	});

	it('does not cancel an execution that already ended', async () => {
		const stepStore = makeStepStore();
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ status: 'cancelled', deadline: past }),
		});

		await handler.handle(event);

		expect(executionCanceller.cancel).not.toHaveBeenCalled();
	});

	it('plans the next steps as usual before the deadline', async () => {
		const stepStore = makeStepStore();
		const { handler, executionCanceller, stepQueue } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ deadline: future }),
		});

		await handler.handle(event);

		expect(executionCanceller.cancel).not.toHaveBeenCalled();
		expect(stepQueue.publish).toHaveBeenCalledTimes(2);
	});

	it('does not acknowledge the step when the cancel throws', async () => {
		const stepStore = makeStepStore();
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ deadline: past }),
		});
		vi.mocked(executionCanceller.cancel).mockRejectedValue(new Error('database down'));

		await expect(handler.handle(event)).rejects.toThrow('database down');

		// The step stays unacknowledged, so reconciliation announces it again.
		expect(stepStore.acknowledgeSettledStep).not.toHaveBeenCalled();
	});
});

describe('StepSettledHandler spawned steps', () => {
	const spawned: Partial<StepRecord> = {
		id: 'step-s',
		nodeId: 'b',
		kind: 'spawned',
		declaringStepId: 'step-a',
		round: 0,
		position: 0,
	};
	const spawnedEvent = { ...event, stepId: 'step-s' };
	const outcomes: Array<[string, Partial<StepRecord>]> = [
		['completed with outputs', { status: 'completed', outputs: [[{ json: { ok: true } }]] }],
		['failed', { status: 'failed', error: { name: 'Error', message: 'boom' } }],
	];

	it.each(outcomes)(
		'neither plans successors nor ends the execution for a spawned step that %s',
		async (_, outcome) => {
			const stepStore = makeStepStore({ ...spawned, ...outcome }, {}, [
				summary('trigger', 'completed', [true]),
				summary('a', 'completed', [true, true]),
				summary('b', 'completed', [true]),
			]);
			const { handler, executionStore, stepQueue, orchestrationQueue, lifecycleEventPublisher } =
				makeHandler(stepStore);

			await handler.handle(spawnedEvent);

			expect(stepStore.createGraphSteps).not.toHaveBeenCalled();
			expect(stepStore.cancelPendingSteps).not.toHaveBeenCalled();
			expect(stepStore.countFinishedGraphSteps).not.toHaveBeenCalled();
			expect(executionStore.finishExecution).not.toHaveBeenCalled();
			expect(stepQueue.publish).not.toHaveBeenCalled();
			expect(orchestrationQueue.publish).not.toHaveBeenCalled();
			// The orchestrator announces the failure of a spawned step too.
			const announced = vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e.type);
			expect(announced).toEqual(outcome.status === 'failed' ? ['step:failed'] : []);
			expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-s');
		},
	);

	async function withDeclaringStep(
		round: number,
		overrides: Partial<StepStore> = {},
		outcome: Partial<StepRecord> = { status: 'completed', outputs: [] },
	) {
		const stepStore = makeStepStore({ ...spawned, ...outcome }, overrides);
		const settled = await stepStore.loadStep('step-s');
		const declaring = await makeStepStore({
			status: 'waiting',
			waitDeclaration: { round },
		}).loadStep('step-a');
		vi.mocked(stepStore.loadStep).mockImplementation(async (id: string) =>
			id === 'step-a' ? declaring : settled,
		);
		return stepStore;
	}

	it.each(outcomes)(
		'wakes the waiting declaring step before the status refresh when the last action of its round %s',
		async (_, outcome) => {
			const stepStore = await withDeclaringStep(
				0,
				{
					loadRoundProgress: vi.fn().mockResolvedValue({ actionCount: 1, settledCount: 1 }),
				},
				outcome,
			);
			const { handler, executionStore, stepQueue } = makeHandler(stepStore);

			await handler.handle(spawnedEvent);

			expect(stepStore.resumeAfterRound).toHaveBeenCalledExactlyOnceWith('step-a', 0);
			expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
				type: 'step:ready',
				executionId: 'exec-1',
				stepId: 'step-a',
			});
			expect(vi.mocked(stepQueue.publish).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(executionStore.refreshLiveStatus).mock.invocationCallOrder[0],
			);
		},
	);

	it('leaves the declaring step waiting and creates no spawned step when its round has an unsettled action', async () => {
		const stepStore = await withDeclaringStep(0, {
			loadRoundProgress: vi.fn().mockResolvedValue({ actionCount: 2, settledCount: 1 }),
		});
		const { handler, stepQueue } = makeHandler(stepStore);

		await handler.handle(spawnedEvent);

		expect(stepStore.loadRoundProgress).toHaveBeenCalledExactlyOnceWith('step-a', 0);
		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});

	it('leaves the round alone and acknowledges the step when the declaring step waits on a later round', async () => {
		const stepStore = await withDeclaringStep(1);
		const { handler, stepQueue } = makeHandler(stepStore);

		await handler.handle(spawnedEvent);

		expect(stepStore.loadRoundProgress).not.toHaveBeenCalled();
		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-s');
	});

	it('rejects and acknowledges nothing when the round that the declaring step waits on does not exist', async () => {
		const stepStore = await withDeclaringStep(0, {
			loadRoundProgress: vi.fn().mockResolvedValue(null),
		});
		const { handler, stepQueue } = makeHandler(stepStore);

		await expect(handler.handle(spawnedEvent)).rejects.toThrow(
			'waits on round 0, which does not exist',
		);

		expect(stepStore.resumeAfterRound).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(stepStore.acknowledgeSettledStep).not.toHaveBeenCalled();
	});

	it('rejects with the store error and acknowledges nothing when the round progress fails to load', async () => {
		const failure = new Error('connection lost');
		const stepStore = await withDeclaringStep(0, {
			loadRoundProgress: vi.fn().mockRejectedValue(failure),
		});
		const { handler, stepQueue, orchestrationQueue, lifecycleEventPublisher } =
			makeHandler(stepStore);

		await expect(handler.handle(spawnedEvent)).rejects.toBe(failure);

		expect(stepQueue.publish).not.toHaveBeenCalled();
		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
		expect(stepStore.acknowledgeSettledStep).not.toHaveBeenCalled();
	});

	it('announces execution:waiting when the settlement leaves only waiting steps', async () => {
		const wait: ExecutionWaitSummary = {
			at: new Date('2026-11-24T10:00:00.000Z'),
			awaitsRequest: false,
			lastDeadline: null,
		};
		const stepStore = makeStepStore({ ...spawned, status: 'completed', outputs: [] });
		const { handler, lifecycleEventPublisher } = makeHandler(stepStore, {
			executionStore: makeExecutionStore(
				{},
				{ refreshLiveStatus: vi.fn().mockResolvedValue(wait) },
			),
		});

		await handler.handle(spawnedEvent);

		expect(vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e.type)).toEqual([
			'execution:waiting',
		]);
	});

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'leaves a %s execution alone',
		async (status) => {
			const stepStore = makeStepStore({ ...spawned, status: 'completed', outputs: [] });
			const { handler, executionStore } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({ status }),
			});

			await handler.handle(spawnedEvent);

			expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
			expect(executionStore.finishExecution).not.toHaveBeenCalled();
			expect(stepStore.acknowledgeSettledStep).toHaveBeenCalledExactlyOnceWith('step-s');
		},
	);
});

describe('StepSettledHandler sub-executions', () => {
	const parent = { executionId: 'exec-parent', stepId: 'step-call', awaited: true };

	function row(
		nodeId: string,
		status: StepStatus,
		outputs: StepSlots | null,
		iteration = 0,
	): StepRecord {
		return {
			id: `step-${nodeId}-${iteration}`,
			executionId: 'exec-1',
			nodeId,
			iteration,
			kind: 'graph',
			status,
			outputs,
			outputSources: null,
			waitDeclaration: null,
			resumeCause: null,
			attempt: 1,
		};
	}

	it('resumes the awaiting parent step with the terminal outputs once the sub-execution completes', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				countFinishedGraphSteps: vi.fn().mockResolvedValue(5),
				loadGraphStepsByNodeIds: vi
					.fn()
					.mockResolvedValue([row('m', 'completed', [[{ json: { done: true } }]])]),
			},
		);
		const { handler, executionStore, stepQueue } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent }),
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		// Only `m` has no outgoing edge, so only its steps are read and only its
		// outputs are the sub-execution's result.
		expect(stepStore.loadGraphStepsByNodeIds).toHaveBeenCalledWith('exec-1', ['m']);
		expect(stepStore.resumeStep).toHaveBeenCalledWith('step-call', {
			kind: 'subExecution',
			executionId: 'exec-1',
			status: 'completed',
			result: [{ nodeId: 'm', iteration: 0, outputs: [[{ json: { done: true } }]] }],
		});
		expect(stepQueue.publish).toHaveBeenCalledWith({
			type: 'step:ready',
			executionId: 'exec-parent',
			stepId: 'step-call',
		});
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledWith('exec-parent');
	});

	it('cancels the pending steps even when the parent resume throws', async () => {
		const stepStore = makeStepStore(
			{ status: 'failed', error: { name: 'TypeError', message: 'boom' } },
			{ resumeStep: vi.fn().mockRejectedValue(new Error('db down')) },
		);
		const { handler } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent }),
		});

		await expect(handler.handle(event)).rejects.toThrow('db down');

		expect(stepStore.cancelPendingSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('resumes the awaiting parent with the error the moment a step fails, then cancels the sub-executions', async () => {
		const error = { name: 'TypeError', message: 'boom' };
		const stepStore = makeStepStore(
			{ status: 'failed', error },
			{ loadFailedGraphSteps: vi.fn().mockResolvedValue([{ error }]) },
		);
		const { handler, stepQueue, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent }),
		});

		await handler.handle(event);

		expect(stepStore.resumeStep).toHaveBeenCalledExactlyOnceWith('step-call', {
			kind: 'subExecution',
			executionId: 'exec-1',
			status: 'failed',
			error,
		});
		expect(stepQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:ready',
			executionId: 'exec-parent',
			stepId: 'step-call',
		});
		expect(executionCanceller.cancelSubExecutions).toHaveBeenCalledExactlyOnceWith('exec-1');
		// The parent first: a cascade that throws must not strand it.
		expect(vi.mocked(stepStore.resumeStep).mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(executionCanceller.cancelSubExecutions).mock.invocationCallOrder[0],
		);
	});

	it('resumes the awaiting parent with the error of the failed step that settled first, not of the step that ended the run', async () => {
		const firstError = { name: 'TypeError', message: 'first boom' };
		const stepStore = makeStepStore(
			{ status: 'failed', error: { name: 'Error', message: 'later boom' } },
			{
				loadFailedGraphSteps: vi.fn().mockResolvedValue([
					{ ...row('a', 'failed', null), error: firstError },
					{ ...row('b', 'failed', null), error: { name: 'Error', message: 'later boom' } },
				]),
			},
		);
		const { handler } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent }),
		});

		await handler.handle(event);

		expect(stepStore.loadFailedGraphSteps).toHaveBeenCalledExactlyOnceWith('exec-1');
		expect(stepStore.resumeStep).toHaveBeenCalledExactlyOnceWith('step-call', {
			kind: 'subExecution',
			executionId: 'exec-1',
			status: 'failed',
			error: firstError,
		});
	});

	it('still cancels the sub-executions when the parent resume throws', async () => {
		const stepStore = makeStepStore(
			{ status: 'failed', error: { name: 'Error', message: 'x' } },
			{ resumeStep: vi.fn().mockRejectedValue(new Error('resume failed')) },
		);
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent }),
		});

		await expect(handler.handle(event)).rejects.toThrow('resume failed');

		expect(executionCanceller.cancelSubExecutions).not.toHaveBeenCalled();
	});

	it('cancels no sub-executions and resumes no parent on a redelivered failure event', async () => {
		const stepStore = makeStepStore({ status: 'failed', error: { name: 'Error', message: 'x' } });
		const { handler, executionCanceller } = makeHandler(stepStore, {
			executionStore: makeExecutionStore(
				{ parent },
				{ finishExecution: vi.fn().mockResolvedValue(null) },
			),
		});

		await handler.handle(event);

		expect(executionCanceller.cancelSubExecutions).not.toHaveBeenCalled();
		expect(stepStore.resumeStep).not.toHaveBeenCalled();
	});

	it('resumes nothing for a parent that does not await the sub-execution', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
		);
		const { handler, stepQueue } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ parent: { ...parent, awaited: false } }),
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(stepStore.resumeStep).not.toHaveBeenCalled();
		expect(stepStore.loadGraphStepsByNodeIds).not.toHaveBeenCalled();
		expect(stepQueue.publish).not.toHaveBeenCalled();
	});

	it('resumes nothing when finishExecution loses the compare-and-set', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
		);
		const { handler } = makeHandler(stepStore, {
			executionStore: makeExecutionStore(
				{ parent },
				{ finishExecution: vi.fn().mockResolvedValue(null) },
			),
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(stepStore.resumeStep).not.toHaveBeenCalled();
	});
});

describe('StepSettledHandler lifecycle events', () => {
	const finished = { executionId: 'exec-1', workflowId: 'wf-1', at: '2026-09-30T08:00:00.000Z' };

	it('announces execution:completed when it records the completion', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
		);
		const { handler, lifecycleEventPublisher, responseSender } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ responseExpectation: { kind: 'runEnd' } }),
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'execution:completed',
			...finished,
		});
		expect(responseSender.send).toHaveBeenCalledExactlyOnceWith({
			type: 'ended',
			executionId: 'exec-1',
			workflowId: 'wf-1',
			status: 'completed',
			lastStep: {
				nodeId: 'm',
				nodeName: 'M',
				status: 'completed',
				outputs: null,
				error: undefined,
			},
		});
	});

	it('announces execution:failed when a step failed', async () => {
		const stepStore = makeStepStore({
			status: 'failed',
			error: { name: 'NodeOperationError', message: 'it broke', stack: 'at trace' },
		});
		const { handler, lifecycleEventPublisher, responseSender } = makeHandler(stepStore, {
			executionStore: makeExecutionStore({ responseExpectation: { kind: 'runEnd' } }),
		});

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(1, {
			type: 'step:failed',
			executionId: 'exec-1',
			stepId: 'step-a',
			nodeId: 'a',
			nodeName: 'A',
			iteration: 0,
			at: expect.any(String) as string,
			error: { name: 'NodeOperationError', message: 'it broke', stack: 'at trace' },
		});
		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(2, {
			type: 'execution:failed',
			...finished,
		});
		expect(lifecycleEventPublisher.publish).toHaveBeenCalledTimes(2);
		expect(responseSender.send).toHaveBeenCalledExactlyOnceWith({
			type: 'ended',
			executionId: 'exec-1',
			workflowId: 'wf-1',
			status: 'failed',
			lastStep: {
				nodeId: 'a',
				nodeName: 'A',
				status: 'failed',
				outputs: null,
				// Only name/message cross the seam; the stack does not.
				error: { name: 'NodeOperationError', message: 'it broke' },
			},
		});
	});

	describe('the ended message for each response expectation', () => {
		const outputs = [[{ json: { a: 1 } }]];
		const finishingStore = () =>
			makeStepStore(
				{ id: 'step-m', nodeId: 'm', outputs },
				{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
			);

		it('sends no ended message when the caller expects none', async () => {
			const { handler, lifecycleEventPublisher, responseSender } = makeHandler(finishingStore(), {
				executionStore: makeExecutionStore({ responseExpectation: { kind: 'none' } }),
			});

			await handler.handle({ ...event, stepId: 'step-m' });

			// The run still ends: only the response is left out.
			expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
				type: 'execution:completed',
				...finished,
			});
			expect(responseSender.send).not.toHaveBeenCalled();
		});

		it('sends the outputs of the last step when the caller expects the run end', async () => {
			const { handler, responseSender } = makeHandler(finishingStore(), {
				executionStore: makeExecutionStore({ responseExpectation: { kind: 'runEnd' } }),
			});

			await handler.handle({ ...event, stepId: 'step-m' });

			expect(responseSender.send).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					type: 'ended',
					lastStep: expect.objectContaining({ nodeId: 'm', outputs }) as unknown,
				}),
			);
		});

		it.each(['stepResponse', 'stream'] as const)(
			'sends no outputs when the caller expects %s',
			async (kind) => {
				const { handler, responseSender } = makeHandler(finishingStore(), {
					executionStore: makeExecutionStore({ responseExpectation: { kind } }),
				});

				await handler.handle({ ...event, stepId: 'step-m' });

				expect(responseSender.send).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						type: 'ended',
						status: 'completed',
						lastStep: expect.objectContaining({ nodeId: 'm', outputs: null }) as unknown,
					}),
				);
			},
		);
	});

	describe('when the caller does not subscribe to lifecycle events', () => {
		const unsubscribed = [
			['is missing', { lifecycleEventSubscription: undefined }],
			['is null', { lifecycleEventSubscription: null }],
			['is none', { lifecycleEventSubscription: { kind: 'none' as const } }],
		] as const;

		it.each(unsubscribed)(
			'announces no completion when the subscription %s',
			async (_name, overrides) => {
				const stepStore = makeStepStore(
					{ id: 'step-m', nodeId: 'm' },
					{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
				);
				const { handler, executionStore, lifecycleEventPublisher, responseSender } = makeHandler(
					stepStore,
					{
						executionStore: makeExecutionStore({
							...overrides,
							responseExpectation: { kind: 'runEnd' },
						}),
					},
				);

				await handler.handle({ ...event, stepId: 'step-m' });

				expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
				// The run still ends, and the response channel is not affected.
				expect(executionStore.finishExecution).toHaveBeenCalledWith('exec-1', 'completed');
				expect(responseSender.send).toHaveBeenCalledOnce();
			},
		);

		it.each(unsubscribed)(
			'announces no failure when the subscription %s',
			async (_name, overrides) => {
				const { handler, executionStore, lifecycleEventPublisher, responseSender } = makeHandler(
					makeStepStore({ status: 'failed' }),
					{
						executionStore: makeExecutionStore({
							...overrides,
							responseExpectation: { kind: 'runEnd' },
						}),
					},
				);

				await handler.handle(event);

				expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
				expect(executionStore.finishExecution).toHaveBeenCalledWith('exec-1', 'failed');
				expect(responseSender.send).toHaveBeenCalledOnce();
			},
		);
	});

	it('announces only the step failure when finishExecution loses the compare-and-set', async () => {
		// Another failure ended the execution and announced its end. This step's
		// failure is still its own, and the relay drops a second outcome for one step.
		const executionStore = makeExecutionStore(
			{},
			{ finishExecution: vi.fn().mockResolvedValue(null) },
		);
		const { handler, lifecycleEventPublisher, responseSender } = makeHandler(
			makeStepStore({ status: 'failed' }),
			{ executionStore },
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				type: 'step:failed',
				stepId: 'step-a',
				// The row has no error, so the event names the node.
				error: { name: 'Error', message: 'The node "A" failed' },
			}),
		);
		expect(responseSender.send).not.toHaveBeenCalled();
	});

	it('announces nothing while any reachable node is unsettled', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{ countFinishedGraphSteps: vi.fn().mockResolvedValue(4) },
		);
		const { handler, lifecycleEventPublisher } = makeHandler(stepStore);

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it.each<StepStatus>(['skipped', 'cancelled'])(
		'announces nothing for a %s step',
		async (status) => {
			const { handler, lifecycleEventPublisher } = makeHandler(makeStepStore({ status }));

			await handler.handle(event);

			expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
		},
	);
});

describe('StepSettledHandler retries', () => {
	const error = { name: 'NodeApiError', message: 'service unavailable' };
	const resumeAt = '2099-01-01T00:00:00.000Z';
	const retry: RetryDecision = () => resumeAt;

	it('never runs a failed step again by default', async () => {
		const stepStore = makeStepStore({ status: 'failed', error, attempt: 1 });
		const { handler, executionStore } = makeHandler(stepStore);

		await handler.handle(event);

		expect(stepStore.scheduleRetry).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
	});

	it('gives a failed step another run at the decided time, and announces no failure', async () => {
		const stepStore = makeStepStore({ status: 'failed', error, attempt: 1 });
		const decideRetry = vi.fn(retry);
		const { handler, executionStore, lifecycleEventPublisher, onRetryScheduled } = makeHandler(
			stepStore,
			{ decideRetry },
		);

		await handler.handle(event);

		expect(decideRetry).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'a' }),
			expect.objectContaining({ id: 'step-a', attempt: 1 }),
		);
		expect(stepStore.scheduleRetry).toHaveBeenCalledExactlyOnceWith('step-a', 1, {
			resumeAt,
			retry: true,
		});
		expect(onRetryScheduled).toHaveBeenCalledOnce();
		// The step now waits, so the execution can be waiting too.
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledWith('exec-1');
		expect(executionStore.finishExecution).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed' }),
		);
	});

	it.each([
		['the engine wrote the error itself', { error: { ...error, origin: 'engine' as const } }],
		[
			'its sub-execution was cancelled',
			{
				resumeCause: {
					kind: 'subExecution' as const,
					executionId: 'child',
					status: 'cancelled' as const,
					error: { name: 'Error', message: 'cancelled' },
				},
			},
		],
	])('does not run a failed step again when %s', async (_, overrides) => {
		const stepStore = makeStepStore({ status: 'failed', error, attempt: 1, ...overrides });
		const decideRetry = vi.fn(retry);
		const { handler, executionStore } = makeHandler(stepStore, { decideRetry });

		await handler.handle(event);

		expect(decideRetry).not.toHaveBeenCalled();
		expect(stepStore.scheduleRetry).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
	});

	it('does not run a failed step again when it declared actions, which is not supported yet', async () => {
		// CET-1494: the rounds of the failed run would stay on the step.
		const stepStore = makeStepStore(
			{ status: 'failed', error, attempt: 1 },
			{ hasRounds: vi.fn().mockResolvedValue(true) },
		);
		const { handler, executionStore } = makeHandler(stepStore, { decideRetry: retry });

		await handler.handle(event);

		expect(stepStore.scheduleRetry).not.toHaveBeenCalled();
		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
	});

	it('does nothing more when another handler of the same failure scheduled the retry first', async () => {
		// Reconciliation can publish the settled event of a step a second time.
		const stepStore = makeStepStore(
			{ status: 'failed', error, attempt: 1 },
			{ scheduleRetry: vi.fn().mockResolvedValue(false) },
		);
		const failed = await stepStore.loadStep('step-a');
		vi.mocked(stepStore.loadStep)
			.mockResolvedValueOnce(failed)
			.mockResolvedValueOnce({ ...failed, status: 'waiting', attempt: 2 });
		const { handler, executionStore, lifecycleEventPublisher } = makeHandler(stepStore, {
			decideRetry: retry,
		});

		await handler.handle(event);

		expect(executionStore.finishExecution).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it('fails the execution when it ended before the retry was scheduled', async () => {
		const stepStore = makeStepStore(
			{ status: 'failed', error, attempt: 1 },
			{ scheduleRetry: vi.fn().mockResolvedValue(false) },
		);
		const { handler, executionStore, lifecycleEventPublisher } = makeHandler(stepStore, {
			decideRetry: retry,
		});

		await handler.handle(event);

		expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
		expect(lifecycleEventPublisher.publish).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed', stepId: 'step-a' }),
		);
	});

	it('does not ask for a retry in an execution that already ended', async () => {
		const stepStore = makeStepStore({ status: 'failed', error, attempt: 1 });
		const decideRetry = vi.fn(retry);
		const { handler } = makeHandler(stepStore, {
			decideRetry,
			executionStore: makeExecutionStore({ status: 'cancelled' }),
		});

		await handler.handle(event);

		expect(decideRetry).not.toHaveBeenCalled();
		expect(stepStore.scheduleRetry).not.toHaveBeenCalled();
	});

	describe('after the last run', () => {
		const continueGraph: WorkflowGraph = {
			...graph,
			nodes: graph.nodes.map((node) =>
				node.id === 'a'
					? {
							...node,
							retryPolicy: {
								retryOn: 'any-error',
								stopAfter: { attempts: 1 },
								onExhausted: 'continue',
							},
						}
					: node,
			),
		};
		const passedThrough: StepSlots = [[{ json: { passed: 'through' } }]];

		it('goes on past the step with its outputs, keeps its error, and plans its successors', async () => {
			const stepStore = makeStepStore({
				status: 'failed',
				error,
				attempt: 1,
				outputs: passedThrough,
			});
			const { handler, executionStore, stepQueue, lifecycleEventPublisher } = makeHandler(
				stepStore,
				{
					executionStore: makeExecutionStore({ graph: continueGraph }),
				},
			);

			await handler.handle(event);

			expect(stepStore.continueStep).toHaveBeenCalledExactlyOnceWith('step-a', 1);
			expect(executionStore.finishExecution).not.toHaveBeenCalledWith('exec-1', 'failed');
			expect(lifecycleEventPublisher.publish).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'step:completed',
					stepId: 'step-a',
					outputs: passedThrough,
				}),
			);
			expect(lifecycleEventPublisher.publish).not.toHaveBeenCalledWith(
				expect.objectContaining({ type: 'step:failed' }),
			);
			// Planned as any completed step: its successor reads the outputs.
			expect(stepStore.createGraphSteps).toHaveBeenCalled();
			expect(stepQueue.publish).toHaveBeenCalled();
		});

		const terminalContinueGraph: WorkflowGraph = {
			...graph,
			nodes: graph.nodes.map((node) =>
				node.id === 'm'
					? {
							...node,
							retryPolicy: {
								retryOn: 'any-error',
								stopAfter: { attempts: 1 },
								onExhausted: 'continue',
							},
						}
					: node,
			),
		};

		it.each([
			['keeps the error of a thrown failure', error, { name: error.name, message: error.message }],
			[
				'drops the error when the node returned the outputs',
				{ ...error, returnedOutputs: true as const },
				undefined,
			],
		])('completes the execution past its last step and %s', async (_, stepError, reportedError) => {
			const stepStore = makeStepStore(
				{
					id: 'step-m',
					nodeId: 'm',
					status: 'failed',
					error: stepError,
					attempt: 1,
					outputs: passedThrough,
				},
				{ countFinishedGraphSteps: vi.fn().mockResolvedValue(5) },
			);
			const { handler, executionStore, responseSender } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({
					graph: terminalContinueGraph,
					responseExpectation: { kind: 'runEnd' },
				}),
			});

			await handler.handle({ ...event, stepId: 'step-m' });

			expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'completed');
			expect(responseSender.send).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'completed',
					lastStep: expect.objectContaining({
						nodeId: 'm',
						status: 'completed',
						outputs: passedThrough,
						error: reportedError,
					}),
				}),
			);
		});

		it('fails the execution when another handler did not continue and the execution ended', async () => {
			const stepStore = makeStepStore(
				{ status: 'failed', error, attempt: 1, outputs: passedThrough },
				{ continueStep: vi.fn().mockResolvedValue(false) },
			);
			const { handler, executionStore } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({ graph: continueGraph }),
			});

			await handler.handle(event);

			expect(executionStore.finishExecution).toHaveBeenCalledExactlyOnceWith('exec-1', 'failed');
		});

		it('does nothing more when another handler of the same failure continued first', async () => {
			const stepStore = makeStepStore(
				{ status: 'failed', error, attempt: 1, outputs: passedThrough },
				{ continueStep: vi.fn().mockResolvedValue(false) },
			);
			const failed = await stepStore.loadStep('step-a');
			vi.mocked(stepStore.loadStep)
				.mockResolvedValueOnce(failed)
				.mockResolvedValueOnce({ ...failed, status: 'completed' });
			const { handler, executionStore, lifecycleEventPublisher } = makeHandler(stepStore, {
				executionStore: makeExecutionStore({ graph: continueGraph }),
			});

			await handler.handle(event);

			expect(executionStore.finishExecution).not.toHaveBeenCalled();
			expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
		});
	});
});
