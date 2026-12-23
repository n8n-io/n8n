import { describe, expect, it, vi } from 'vitest';

import type { ExternalDependencies, IStepExecutor } from '../../dependencies';
import { deriveLoops, type WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	type LifecycleEventPublisher,
	type LifecycleEvent,
} from '../../lifecycle-events';
import { noopExecutionResponseSender, type ExecutionResponseSender } from '../../response-channel';
import type { OrchestrationMessage, WorkQueuePublisher } from '../../queue';
import {
	ExecutionNotFoundError,
	type ExecutionRecord,
	type ExecutionStore,
	type ExecutionWaitSummary,
} from '../execution-store';
import {
	stepKeyId,
	type ActionDeclaration,
	type ActionsDeclaration,
	type ResumeCause,
	type StepSlots,
	type StepStatus,
	type WaitDeclaration,
} from '../execution.types';
import { InvalidParentLinkError, type StartExecutionService } from '../start-execution.service';
import { attachContinueOutputs, attachStepErrorDetails } from '../step-error-details';
import type { StepJournalStore } from '../step-journal-store';
import { resolveInputReads, StepReadyHandler } from '../step-ready-handler';
import type {
	NumberedRoundRecord,
	RoundRecord,
	SpawnedStepOutcome,
	StepRecord,
	StepStore,
	StepSummary,
} from '../step-store';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

/** Key for a `loadGraphStepsByKeys` result at iteration 0, as the handler requests them. */
const at = (nodeId: string) => stepKeyId({ nodeId, iteration: 0 });

/** A predecessor row as `loadGraphStepsByKeys` returns it, keyed at iteration 0. */
function stepRow(nodeId: string, status: StepStatus, outputs: StepSlots | null = null): StepRecord {
	return {
		id: `step-${nodeId}`,
		executionId: 'exec-1',
		nodeId,
		iteration: 0,
		kind: 'graph',
		status,
		outputs,
		outputSources: null,
		waitDeclaration: null,
		resumeCause: null,
		attempt: 1,
	};
}

/** trigger -> a -> b, so `a` has the trigger as its only predecessor. */
const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'T', type: 'trigger' },
		{ id: 'a', name: 'A', type: 'v1-node', config: { some: 'config' } },
		{ id: 'b', name: 'B', type: 'v1-node' },
	],
	edges: [
		{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
		{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
	],
};

/** A publisher fake; tests that care assert on `publish`. */
function makeLifecycleEventPublisher(): LifecycleEventPublisher {
	return { publish: vi.fn(), stop: vi.fn() };
}

/** The one method of the start service the handler calls; a stub stands in for the class. */
type SubExecutionStarter = Pick<StartExecutionService, 'start'>;

function makeSubExecutionStarter(): SubExecutionStarter {
	return { start: vi.fn().mockResolvedValue({ executionId: 'exec-sub' }) };
}

/** Handler with a throwaway publisher, for the tests that ignore it. */

function makeHandler(
	executionStore: ExecutionStore,
	stepStore: StepStore,
	queue: WorkQueuePublisher<OrchestrationMessage>,
	dependencies: ExternalDependencies,
	lifecycleEventPublisher: LifecycleEventPublisher = makeLifecycleEventPublisher(),
	responseSender: ExecutionResponseSender = noopExecutionResponseSender,
	onStepSuspended?: () => void,
	subExecutionStarter: SubExecutionStarter = makeSubExecutionStarter(),
	stepJournalStore: StepJournalStore = { appendEntries: vi.fn().mockResolvedValue(null) },
): StepReadyHandler {
	return new StepReadyHandler(
		executionStore,
		stepStore,
		stepJournalStore,
		queue,
		dependencies,
		new LifecycleEventPublisherFactory(lifecycleEventPublisher),
		responseSender,
		subExecutionStarter as StartExecutionService,
		onStepSuspended,
	);
}

function makeExecutionStore(
	overrides: Partial<Omit<ExecutionRecord, 'graph'>> & { graph?: WorkflowGraph } = {},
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
	};
}

function makeStepStore(step: Partial<StepRecord> = {}, overrides: Partial<StepStore> = {}) {
	const record = {
		id: 'step-a',
		executionId: 'exec-1',
		nodeId: 'a',
		iteration: 0,
		kind: 'graph',
		status: 'running',
		outputs: null,
		outputSources: null,
		waitDeclaration: null,
		resumeCause: null,
		attempt: 1,
		...step,
	} as StepRecord;
	return {
		createGraphSteps: vi.fn(),
		loadStep: vi.fn().mockResolvedValue(record),
		claimStep: vi.fn().mockResolvedValue(record),
		completeStep: vi.fn().mockResolvedValue(true),
		failStep: vi.fn().mockResolvedValue(true),
		cancelPendingSteps: vi.fn(),
		cancelStep: vi.fn().mockResolvedValue(true),
		loadGraphStepsByKeys: vi
			.fn()
			.mockResolvedValue({ [at('trigger')]: stepRow('trigger', 'completed', [{}]) }),
		loadGraphStepSummariesByKeys: vi.fn().mockResolvedValue({}),
		loadLatestGraphStepSummaries: vi.fn().mockResolvedValue({}),
		loadAllGraphSteps: vi.fn().mockResolvedValue([]),
		loadGraphStepsByNodeIds: vi.fn().mockResolvedValue([]),
		loadWaitingSteps: vi.fn().mockResolvedValue([]),
		countFinishedGraphSteps: vi.fn().mockResolvedValue(0),
		loadFailedGraphSteps: vi.fn().mockResolvedValue([]),
		suspendStep: vi.fn().mockResolvedValue(true),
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
		acknowledgeSettledStep: vi.fn(),
		findStaleRoundSteps: vi.fn(),
		renewRoundStep: vi.fn(),
		acknowledgeStartedRound: vi.fn(),
		failWaitingStep: vi.fn().mockResolvedValue(true),
		scheduleRetry: vi.fn(),
		continueStep: vi.fn(),
		recordRound: vi.fn().mockResolvedValue(0),
		hasRounds: vi.fn().mockResolvedValue(false),
		loadRound: vi.fn().mockResolvedValue(null),
		loadAction: vi.fn().mockResolvedValue(null),
		createSpawnedSteps: vi.fn().mockResolvedValue([]),
		loadRoundProgress: vi.fn(),
		loadRounds: vi.fn().mockResolvedValue([]),
		loadSpawnedStepOutcomes: vi.fn().mockResolvedValue([]),
		resumeAfterRound: vi.fn(),
		...overrides,
	} satisfies StepStore;
}

function makeQueue(): WorkQueuePublisher<OrchestrationMessage> {
	return fakeWorkQueuePublisher();
}

function makeExecutor(result: unknown = { outputs: [[{ json: { ok: true } }]] }): IStepExecutor {
	return { execute: vi.fn().mockResolvedValue(result) };
}

const event = { type: 'step:ready', executionId: 'exec-1', stepId: 'step-a' } as const;

describe('StepReadyHandler', () => {
	it('claims the step, runs it through the executor without an action, records its outputs and reports completion', async () => {
		const stepStore = makeStepStore(
			{},
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('trigger')]: stepRow('trigger', 'completed', [{ body: { hello: 'world' } }]),
				}),
			},
		);
		const queue = makeQueue();
		const executor = makeExecutor({ outputs: [[{ json: { ok: true } }]] });
		// a stale payload on the execution record must not be consulted: the
		// trigger's step row is the one source of its output
		const executionStore = makeExecutionStore({ triggerOutputs: [{ body: { stale: true } }] });
		const handler = makeHandler(executionStore, stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.claimStep).toHaveBeenCalledWith('step-a');
		// 'a' sits behind the trigger; its input slot 0 is the trigger's output slot 0
		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'trigger', iteration: 0 },
		]);
		expect(executor.execute).toHaveBeenCalledWith({
			node: { id: 'a', name: 'A', type: 'v1-node', config: { some: 'config' } },
			inputs: [{ body: { hello: 'world' } }],
			inputSources: [
				[{ nodeId: 'trigger', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }],
			],
			context: {
				executionId: 'exec-1',
				stepId: 'step-a',
				workflowId: 'wf-1',
				mode: 'production',
				iteration: 0,
				callerContext: { hostMode: 'trigger' },
				responseExpectation: { kind: 'none' },
			},
			// The step can answer the caller while it runs.
			respond: { send: expect.any(Function), chunk: expect.any(Function) },
			appendToJournal: expect.any(Function),
		});
		expect(vi.mocked(executor.execute).mock.calls[0][0]).not.toHaveProperty('action');
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { ok: true } }]],
			null,
		);
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('hands the caller context of the execution to the executor', async () => {
		const executor = makeExecutor();
		const callerContext = { userId: 'user-1', projectId: 'project-1', hostMode: 'webhook' };
		const executionStore = makeExecutionStore({ callerContext });
		const handler = makeHandler(executionStore, makeStepStore(), makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ type: 'step:ready', executionId: 'exec-1', stepId: 'step-a' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				context: expect.objectContaining({ executionId: 'exec-1', callerContext }) as unknown,
			}),
		);
	});

	it.each([
		['stepResponse', 'response'],
		['stream', 'chunk'],
		['runEnd', undefined],
		['none', undefined],
	] as const)(
		'gives the step an emitter that obeys the stored expectation %s',
		async (kind, sentType) => {
			const responseSender: ExecutionResponseSender = { send: vi.fn(), stop: vi.fn() };
			const executor: IStepExecutor = {
				execute: vi.fn(async (request) => {
					await Promise.resolve();
					request.respond.send(() => ({ ok: true }));
					request.respond.chunk(() => ({ ok: true }));
					return { outputs: [[{ json: { ok: true } }]] };
				}),
			};
			const handler = makeHandler(
				makeExecutionStore({ responseExpectation: { kind } }),
				makeStepStore(),
				makeQueue(),
				{ v1StepExecutor: executor },
				makeLifecycleEventPublisher(),
				responseSender,
			);

			await handler.handle(event);

			expect(executor.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					context: expect.objectContaining({ responseExpectation: { kind } }) as unknown,
				}),
			);
			if (sentType) {
				expect(responseSender.send).toHaveBeenCalledExactlyOnceWith({
					type: sentType,
					executionId: 'exec-1',
					payload: { ok: true },
				});
			} else {
				expect(responseSender.send).not.toHaveBeenCalled();
			}
		},
	);

	it('reads inputs from the predecessor step outputs when the predecessor is not the trigger', async () => {
		const executor = makeExecutor();
		// step 'b', whose only predecessor is 'a'
		const stepStore = makeStepStore(
			{ id: 'step-b', nodeId: 'b' },
			{
				loadGraphStepsByKeys: vi
					.fn()
					.mockResolvedValue({ [at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]) }),
			},
		);
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-b' });

		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'a', iteration: 0 },
		]);
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({ inputs: [[{ json: { from: 'a' } }]] }),
		);
	});

	it('gathers a fan-in: each input slot from its predecessor', async () => {
		// trigger fans out to a and b, which converge on m's two input slots
		const diamond: WorkflowGraph = {
			nodes: [...graph.nodes, { id: 'm', name: 'M', type: 'v1-node' }],
			edges: [
				{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
				{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 1 },
			],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]),
					[at('b')]: stepRow('b', 'completed', [[{ json: { from: 'b' } }]]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: diamond }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		// one round trip for all predecessors
		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledTimes(1);
		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'a', iteration: 0 },
			{ nodeId: 'b', iteration: 0 },
		]);
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a' } }], [{ json: { from: 'b' } }]],
				inputSources: [
					[{ nodeId: 'a', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }],
					[{ nodeId: 'b', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }],
				],
			}),
		);
	});

	/** trigger fans out to a and b, which both feed m's input slot 0. */
	const converging: WorkflowGraph = {
		nodes: [...graph.nodes, { id: 'm', name: 'M', type: 'v1-node' }],
		edges: [
			{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
			{ from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 },
			{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
			{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 0 },
		],
	};

	it('joins two live edges into one slot, and reports both sources', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]),
					[at('b')]: stepRow('b', 'completed', [
						[{ json: { from: 'b1' } }, { json: { from: 'b2' } }],
					]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: converging }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a' } }, { json: { from: 'b1' } }, { json: { from: 'b2' } }]],
				inputSources: [
					[
						{ nodeId: 'a', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
						{ nodeId: 'b', outputIndex: 0, iteration: 0, offset: 0, itemCount: 2 },
					],
				],
			}),
		);
	});

	it('joins in the order of the source nodes, not of the edges', async () => {
		// b -> m is listed before a -> m, but a comes before b in the node list
		const [toA, toB, aToM, bToM] = converging.edges;
		const edgesOutOfOrder: WorkflowGraph = { ...converging, edges: [toA, toB, bToM, aToM] };
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]),
					[at('b')]: stepRow('b', 'completed', [[{ json: { from: 'b' } }]]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(
			makeExecutionStore({ graph: edgesOutOfOrder }),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: executor },
		);

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a' } }, { json: { from: 'b' } }]],
				inputSources: [
					[
						{ nodeId: 'a', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
						{ nodeId: 'b', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
					],
				],
			}),
		);
	});

	it('joins two outputs of one node into one slot by output index', async () => {
		// a's output 1 is listed before its output 0
		const twoOutputs: WorkflowGraph = {
			nodes: converging.nodes,
			edges: [
				{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 1, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
			],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [
						[{ json: { from: 'a0' } }],
						[{ json: { from: 'a1' } }],
					]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: twoOutputs }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a0' } }, { json: { from: 'a1' } }]],
				inputSources: [
					[
						{ nodeId: 'a', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
						{ nodeId: 'a', outputIndex: 1, iteration: 0, offset: 0, itemCount: 1 },
					],
				],
			}),
		);
	});

	it('feeds a slot from its only live edge when the first edge is dead', async () => {
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'skipped'),
					[at('b')]: stepRow('b', 'completed', [[{ json: { from: 'b' } }]]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: converging }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'b' } }]],
				inputSources: [[{ nodeId: 'b', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }]],
			}),
		);
	});

	it('reports no source for a slot every edge left dead', async () => {
		// a and b were skipped; the trigger also feeds m's slot 1, live
		const withSecondSlot: WorkflowGraph = {
			...converging,
			edges: [...converging.edges, { from: 'trigger', to: 'm', outputIndex: 0, inputIndex: 1 }],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('trigger')]: stepRow('trigger', 'completed', [[{ json: { from: 't' } }]]),
					[at('a')]: stepRow('a', 'skipped'),
					[at('b')]: stepRow('b', 'skipped'),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(
			makeExecutionStore({ graph: withSecondSlot }),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: executor },
		);

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [null, [{ json: { from: 't' } }]],
				inputSources: [
					[],
					[{ nodeId: 'trigger', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }],
				],
			}),
		);
	});

	it.each([
		{ order: 'the first', a: { scalar: true }, b: [{ json: { from: 'b' } }] },
		{ order: 'the second', a: [{ json: { from: 'a' } }], b: { scalar: true } },
	])(
		'throws, running nothing, when $order of two live values into one slot is not a list',
		async ({ a, b }) => {
			const stepStore = makeStepStore(
				{ id: 'step-m', nodeId: 'm' },
				{
					loadGraphStepsByKeys: vi.fn().mockResolvedValue({
						[at('a')]: stepRow('a', 'completed', [a]),
						[at('b')]: stepRow('b', 'completed', [b]),
					}),
				},
			);
			const executor = makeExecutor();
			const handler = makeHandler(
				makeExecutionStore({ graph: converging }),
				stepStore,
				makeQueue(),
				{
					v1StepExecutor: executor,
				},
			);

			await expect(handler.handle({ ...event, stepId: 'step-m' })).rejects.toThrow(/not all lists/);
			expect(executor.execute).not.toHaveBeenCalled();
		},
	);

	it('leaves an input slot no edge feeds null', async () => {
		const gapped: WorkflowGraph = {
			nodes: [...graph.nodes, { id: 'm', name: 'M', type: 'v1-node' }],
			edges: [
				{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
				{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 2 },
			],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]),
					[at('b')]: stepRow('b', 'completed', [[{ json: { from: 'b' } }]]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: gapped }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a' } }], null, [{ json: { from: 'b' } }]],
			}),
		);
	});

	it('feeds two input slots from one predecessor wired to both', async () => {
		const doubled: WorkflowGraph = {
			nodes: [...graph.nodes, { id: 'm', name: 'M', type: 'v1-node' }],
			edges: [
				{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 1 },
			],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi
					.fn()
					.mockResolvedValue({ [at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]) }),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: doubled }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'a', iteration: 0 },
		]);
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { from: 'a' } }], [{ json: { from: 'a' } }]],
			}),
		);
	});

	it('records multi-slot outputs verbatim', async () => {
		// An If that routed everything to the taken branch: slot 0 has items,
		// slot 1 is dead. Recording is shape-agnostic; planning reads the
		// slots to decide which branches live.
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor = makeExecutor({ outputs: [[{ json: { taken: true } }], null] });
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { taken: true } }], null],
			null,
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('completes a step that fires nothing despite having successors', async () => {
		// a dead output is a legal outcome now: the settlement handler skips the
		// successors instead of this step failing
		const stepStore = makeStepStore();
		const executor = makeExecutor({ outputs: [] });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith('step-a', 1, [], null);
	});

	it('completes a terminal step that leaves its output slot unfilled', async () => {
		// nothing is connected to b's output, so declining to fire it means nothing
		const stepStore = makeStepStore(
			{ id: 'step-b', nodeId: 'b' },
			{
				loadGraphStepsByKeys: vi
					.fn()
					.mockResolvedValue({ [at('a')]: stepRow('a', 'completed', [[{ json: { from: 'a' } }]]) }),
			},
		);
		const executor = makeExecutor({ outputs: [null] });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-b' });

		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith('step-b', 1, [null], null);
	});

	it('routes from the output slot the edge names', async () => {
		// b reads a's second output slot: exactly the If/Switch shape
		const routed: WorkflowGraph = {
			nodes: graph.nodes,
			edges: [graph.edges[0], { from: 'a', to: 'b', outputIndex: 1, inputIndex: 0 }],
		};
		const stepStore = makeStepStore(
			{ id: 'step-b', nodeId: 'b' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('a')]: stepRow('a', 'completed', [[{ json: { slot: 0 } }], [{ json: { slot: 1 } }]]),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: routed }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-b' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({ inputs: [[{ json: { slot: 1 } }]] }),
		);
	});

	it('reads null from an input slot fed by a skipped predecessor', async () => {
		// m runs on b's live edge; its other input came from skipped c and reads
		// null — dead edges carry explicitly no data, not fabricated items
		const merged: WorkflowGraph = {
			nodes: [
				...graph.nodes,
				{ id: 'c', name: 'C', type: 'v1-node' },
				{ id: 'm', name: 'M', type: 'v1-node' },
			],
			edges: [
				...graph.edges,
				{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 0 },
				{ from: 'c', to: 'm', outputIndex: 0, inputIndex: 1 },
			],
		};
		const stepStore = makeStepStore(
			{ id: 'step-m', nodeId: 'm' },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('b')]: stepRow('b', 'completed', [[{ json: { from: 'b' } }]]),
					[at('c')]: stepRow('c', 'skipped'),
				}),
			},
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ graph: merged }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-m' });

		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({ inputs: [[{ json: { from: 'b' } }], null] }),
		);
	});

	it.each([
		{
			reason: 'the predecessor row is still unsettled',
			rows: () => ({ [at('trigger')]: stepRow('trigger', 'running') }),
		},
		{
			reason: 'the predecessor has no row at all',
			rows: () => ({}),
		},
	])('throws, running nothing, when $reason', async ({ rows }) => {
		// a step is planned only once every predecessor settled, so anything else
		// means the planner and the store disagree — running on a fabricated
		// empty input would mask that
		const stepStore = makeStepStore(
			{},
			{ loadGraphStepsByKeys: vi.fn().mockResolvedValue(rows()) },
		);
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await expect(handler.handle(event)).rejects.toMatchObject({
			name: 'UnexpectedError',
			message: expect.stringContaining('not settled') as string,
		});

		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
	});

	it('is a no-op when the step cannot be claimed (duplicate delivery)', async () => {
		const stepStore = makeStepStore({}, { claimStep: vi.fn().mockResolvedValue(null) });
		const queue = makeQueue();
		const executor = makeExecutor();
		const executionStore = makeExecutionStore();
		const handler = makeHandler(executionStore, stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		// the claim comes first, so a duplicate touches nothing else
		expect(stepStore.loadStep).not.toHaveBeenCalled();
		expect(executionStore.loadExecution).not.toHaveBeenCalled();
		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('does nothing and does not reject when the execution has no row after the claim', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor = makeExecutor();
		const executionStore = makeExecutionStore();
		vi.mocked(executionStore.loadExecution).mockRejectedValue(new ExecutionNotFoundError('exec-1'));
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			executionStore,
			stepStore,
			queue,
			{ v1StepExecutor: executor },
			lifecycleEventPublisher,
		);

		await expect(handler.handle(event)).resolves.toBeUndefined();

		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.cancelStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it.each([
		{ reason: 'the missing execution is another one', step: {}, missingExecutionId: 'exec-2' },
		{
			reason: 'the execution has no row and the claimed step belongs to another execution',
			step: { executionId: 'exec-other' },
			missingExecutionId: 'exec-1',
		},
	])('rejects when $reason', async ({ step, missingExecutionId }) => {
		const executionStore = makeExecutionStore();
		vi.mocked(executionStore.loadExecution).mockRejectedValue(
			new ExecutionNotFoundError(missingExecutionId),
		);
		const handler = makeHandler(executionStore, makeStepStore(step), makeQueue(), {
			v1StepExecutor: makeExecutor(),
		});

		await expect(handler.handle(event)).rejects.toBeInstanceOf(ExecutionNotFoundError);
	});

	it('rejects when the execution load fails for another reason', async () => {
		const executionStore = makeExecutionStore();
		const loadError = new Error('connection lost');
		vi.mocked(executionStore.loadExecution).mockRejectedValue(loadError);
		const handler = makeHandler(executionStore, makeStepStore(), makeQueue(), {
			v1StepExecutor: makeExecutor(),
		});

		await expect(handler.handle(event)).rejects.toBe(loadError);
	});

	it('settles a claimed step as cancelled when its execution has ended, announcing nothing', async () => {
		// the claim already happened, so the row would otherwise sit `running`
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor = makeExecutor();
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore({ status: 'cancelled' }),
			stepStore,
			queue,
			{ v1StepExecutor: executor },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(stepStore.claimStep).toHaveBeenCalledWith('step-a');
		expect(stepStore.cancelStep).toHaveBeenCalledExactlyOnceWith('step-a', 1);
		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it('runs the step when the execution is waiting', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore({ status: 'waiting' }), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(executor.execute).toHaveBeenCalledOnce();
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { ok: true } }]],
			null,
		);
		expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('does not report a failure when another owner took the step over', async () => {
		const stepStore = makeStepStore({}, { failStep: vi.fn().mockResolvedValue(false) });
		const queue = makeQueue();
		const publisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			queue,
			{ v1StepExecutor: { execute: vi.fn().mockRejectedValue(new Error('node failed')) } },
			publisher,
		);

		await handler.handle(event);

		expect(stepStore.failStep).toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
		expect(publisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed' }),
		);
	});

	it('does not report completion when the lifecycle event is not recorded', async () => {
		const stepStore = makeStepStore({}, { completeStep: vi.fn().mockResolvedValue(false) });
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: makeExecutor(),
		});

		await handler.handle(event);

		expect(stepStore.completeStep).toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('writes the outcome with the attempt of its claim', async () => {
		// The reconciliation sweeper queued the step again one time before this claim.
		const stepStore = makeStepStore({ attempt: 2 });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: makeExecutor(),
		});

		await handler.handle(event);

		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			2,
			[[{ json: { ok: true } }]],
			null,
		);
	});

	it('hands the executor a function that appends to the journal of the step with the attempt of its claim', async () => {
		const stepJournalStore: StepJournalStore = {
			appendEntries: vi.fn().mockResolvedValue({ attempt: 2, round: 0 }),
		};
		const executor: IStepExecutor = {
			execute: vi.fn(async ({ appendToJournal }) => {
				await appendToJournal([{ call: 1 }, { call: 2 }]);
				return { outputs: [[{ json: { ok: true } }]] };
			}),
		};
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({ attempt: 2 }),
			makeQueue(),
			{ v1StepExecutor: executor },
			makeLifecycleEventPublisher(),
			noopExecutionResponseSender,
			undefined,
			makeSubExecutionStarter(),
			stepJournalStore,
		);

		await handler.handle(event);

		expect(stepJournalStore.appendEntries).toHaveBeenCalledExactlyOnceWith('exec-1', 'step-a', 2, [
			{ call: 1 },
			{ call: 2 },
		]);
	});

	it('rejects the append of the executor with the error of the journal store, and records the step as failed with it', async () => {
		const storeError = new Error('journal insert failed');
		const stepJournalStore: StepJournalStore = {
			appendEntries: vi.fn().mockRejectedValue(storeError),
		};
		let append: Promise<void> | undefined;
		const executor: IStepExecutor = {
			execute: vi.fn(async ({ appendToJournal }) => {
				append = appendToJournal([{ call: 1 }]);
				await append;
				return { outputs: [[{ json: { ok: true } }]] };
			}),
		};
		const stepStore = makeStepStore({ attempt: 2 });
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: executor },
			makeLifecycleEventPublisher(),
			noopExecutionResponseSender,
			undefined,
			makeSubExecutionStarter(),
			stepJournalStore,
		);

		await handler.handle(event);

		await expect(append).rejects.toBe(storeError);
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			2,
			expect.objectContaining({ message: 'journal insert failed' }),
		);
		expect(stepStore.completeStep).not.toHaveBeenCalled();
	});

	it('claims the step but throws, recording nothing, when the event names an execution the step is not part of', async () => {
		const stepStore = makeStepStore({ executionId: 'exec-other' });
		const queue = makeQueue();
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await expect(handler.handle(event)).rejects.toThrow(
			'step step-a belongs to execution exec-other, but the event claims exec-1',
		);

		expect(stepStore.claimStep).toHaveBeenCalledWith('step-a');
		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('propagates a failure to record a completed step rather than failing the step', async () => {
		// the step ran; a write blip must not record it as if the node failed
		const stepStore = makeStepStore(
			{},
			{ completeStep: vi.fn().mockRejectedValue(new Error('connection reset')) },
		);
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: makeExecutor(),
		});

		await expect(handler.handle(event)).rejects.toThrow('connection reset');

		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('records the error and reports completion when the executor throws', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor: IStepExecutor = {
			execute: vi.fn().mockRejectedValue(new TypeError('node blew up')),
		};
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.failStep).toHaveBeenCalledWith('step-a', 1, {
			name: 'TypeError',
			message: 'node blew up',
			// the stack is what makes a failed step debuggable
			stack: expect.stringContaining('TypeError: node blew up') as string,
		});
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		// the orchestrator still has to hear about it
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('records the details an executor hands over with its error', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor: IStepExecutor = {
			execute: vi
				.fn()
				.mockRejectedValue(attachStepErrorDetails(new RangeError('too many items'), { limit: 10 })),
		};
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.failStep).toHaveBeenCalledWith('step-a', 1, {
			name: 'RangeError',
			message: 'too many items',
			stack: expect.stringContaining('RangeError: too many items') as string,
			details: { limit: 10 },
		});
	});

	// A v1 node runs user code, which can reject with anything — a non-Error still
	// has to land as a recorded failure rather than escaping the handler.
	it('records a non-Error rejection as a failure', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executor: IStepExecutor = { execute: vi.fn().mockRejectedValue('just a string') };
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.failStep).toHaveBeenCalledWith('step-a', 1, {
			name: 'Error',
			message: 'just a string',
		});
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	/**
	 * Context validation runs only after the claim (the execution status has
	 * to be checked post-claim, and the context load comes with it), so the
	 * handler throws with the step left `running` for reconciliation
	 * (CAT-2938) or internal consistency checks (CET-316) to resolve.
	 */
	it.each([
		{
			reason: 'no executor is configured for its step type',
			stepId: 'step-a',
			steps: () => makeStepStore(),
			execution: () => makeExecutionStore(),
			deps: (): ExternalDependencies => ({}),
			expected: { name: 'UnimplementedError', message: 'v1-node' },
		},
		{
			reason: 'its node is absent from the execution graph',
			stepId: 'step-a',
			steps: () => makeStepStore({ nodeId: 'ghost' }),
			execution: () => makeExecutionStore(),
			deps: (executor: IStepExecutor): ExternalDependencies => ({ v1StepExecutor: executor }),
			expected: { name: 'UnexpectedError', message: 'ghost' },
		},
	])(
		'claims the step but throws, recording nothing, when $reason',
		async ({ stepId, steps, execution, deps, expected }) => {
			const stepStore = steps();
			const queue = makeQueue();
			const executor = makeExecutor();
			const handler = makeHandler(execution(), stepStore, queue, deps(executor));

			await expect(handler.handle({ ...event, stepId })).rejects.toMatchObject({
				name: expected.name,
				message: expect.stringContaining(expected.message) as string,
			});

			expect(stepStore.claimStep).toHaveBeenCalledWith(stepId);
			expect(executor.execute).not.toHaveBeenCalled();
			expect(stepStore.completeStep).not.toHaveBeenCalled();
			expect(stepStore.failStep).not.toHaveBeenCalled();
			expect(queue.publish).not.toHaveBeenCalled();
		},
	);

	/**
	 * Graph shapes ruled out by `validateExecutableGraph` are only detected after
	 * the claim, so the handler throws and leaves the step `running` — such a
	 * graph should never have been admitted, making this a bug, not a case to
	 * record. Reconciliation (CAT-2938) or internal consistency checks
	 * (CET-316) will resolve these.
	 */
	it.each([
		{
			reason: 'its node has no predecessor in the graph',
			stepId: 'step-orphan',
			steps: () => makeStepStore({ id: 'step-orphan', nodeId: 'orphan' }),
			execution: () =>
				makeExecutionStore({
					graph: {
						nodes: [...graph.nodes, { id: 'orphan', name: 'Orphan', type: 'v1-node' }],
						edges: graph.edges,
					},
				}),
			deps: (executor: IStepExecutor): ExternalDependencies => ({ v1StepExecutor: executor }),
			expected: { name: 'UnexpectedError', message: 'no predecessor' },
		},
	])(
		'throws after claiming the step, recording nothing, when $reason',
		async ({ stepId, steps, execution, deps, expected }) => {
			const stepStore = steps();
			const queue = makeQueue();
			const executor = makeExecutor();
			const handler = makeHandler(execution(), stepStore, queue, deps(executor));

			await expect(handler.handle({ ...event, stepId })).rejects.toMatchObject({
				name: expected.name,
				message: expect.stringContaining(expected.message) as string,
			});

			expect(stepStore.claimStep).toHaveBeenCalledWith(stepId);
			expect(executor.execute).not.toHaveBeenCalled();
			expect(stepStore.completeStep).not.toHaveBeenCalled();
			expect(stepStore.failStep).not.toHaveBeenCalled();
			expect(queue.publish).not.toHaveBeenCalled();
		},
	);
});

describe('StepReadyHandler waits', () => {
	/** A deadline wait with its captured outputs, as a time-mode Wait node will declare it. */
	const timeWait: WaitDeclaration = {
		resumeAt: '2099-01-01T00:00:00.000Z',
		outputsAtDeadline: [[{ json: { passed: 'through' } }]],
	};

	it('suspends the step and announces no settlement when the executor declares a wait', async () => {
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const executionStore = makeExecutionStore();
		const handler = makeHandler(executionStore, stepStore, queue, {
			v1StepExecutor: makeExecutor({ wait: timeWait }),
		});

		await handler.handle(event);

		expect(stepStore.suspendStep).toHaveBeenCalledWith('step-a', 1, timeWait);
		// `waiting` is not settled: the step has no outcome yet, so nothing may
		// plan behind it and nothing may count it towards the execution's end.
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('reports the suspension once the row is written, so the sweeper can re-arm', async () => {
		const stepStore = makeStepStore();
		const onStepSuspended = vi.fn(() => {
			expect(stepStore.suspendStep).toHaveBeenCalled();
		});
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ wait: timeWait }) },
			makeLifecycleEventPublisher(),
			noopExecutionResponseSender,
			onStepSuspended,
		);

		await handler.handle(event);

		expect(onStepSuspended).toHaveBeenCalledTimes(1);
	});

	it('reports no suspension when the step was taken over or its execution ended', async () => {
		const stepStore = makeStepStore();
		vi.mocked(stepStore.suspendStep).mockResolvedValue(false);
		const onStepSuspended = vi.fn();
		const executionStore = makeExecutionStore();
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			executionStore,
			stepStore,
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ wait: timeWait }) },
			lifecycleEventPublisher,
			noopExecutionResponseSender,
			onStepSuspended,
		);

		await handler.handle(event);

		expect(onStepSuspended).not.toHaveBeenCalled();
		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:waiting' }),
		);
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
	});

	it('suspends a wait that only a resume request ends', async () => {
		const openWait: WaitDeclaration = { resumeBinding: 'execution' };
		const stepStore = makeStepStore();
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: makeExecutor({ wait: openWait }),
		});

		await handler.handle(event);

		expect(stepStore.suspendStep).toHaveBeenCalledWith('step-a', 1, openWait);
	});

	it('fails the step when the declaration names a deadline it cannot parse', async () => {
		// `wait_till` is derived from `resumeAt` in the statement that suspends the
		// step, so a value no date can be made from fails that write and leaves the
		// claimed step running. The declaration crosses the executor seam, so this
		// is the executor's bug, and the step that ran is recorded as failed.
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: makeExecutor({
				wait: {
					resumeAt: 'the day after tomorrow',
					outputsAtDeadline: [[{ json: {} }]],
				},
			}),
		});

		await handler.handle(event);

		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({
				message: expect.stringContaining('deadline that is not a date') as string,
			}),
		);
	});

	it('fails the step when the declaration names a deadline but captures no outputs', async () => {
		// The engine emits `outputsAtDeadline` when the deadline fires, and it never
		// runs the step again to produce them. Suspending would defer the failure to
		// the sweep, which finds it with the row already `queued`.
		const stepStore = makeStepStore();
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: makeExecutor({
				wait: { resumeAt: '2099-01-01T00:00:00.000Z' },
			}),
		});

		await handler.handle(event);

		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({
				message: expect.stringContaining('no outputs to emit at it') as string,
			}),
		);
	});

	it.each([{}, { resumeBinding: null }, { resumeBinding: 'bogus' }])(
		'fails the step when the declaration can never resume %#',
		async (declaration) => {
			// No deadline and no resume request means nothing would ever end this
			// wait, so suspending would strand the execution. The declaration comes
			// across the executor seam, so this is the executor's bug — but the node
			// has already run, and a step that ran is recorded, not left running.
			const stepStore = makeStepStore();
			const queue = makeQueue();
			const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
				v1StepExecutor: makeExecutor({ wait: declaration as WaitDeclaration }),
			});

			await handler.handle(event);

			expect(stepStore.suspendStep).not.toHaveBeenCalled();
			expect(stepStore.failStep).toHaveBeenCalledWith(
				'step-a',
				1,
				// The engine's own error, so the step never runs again.
				expect.objectContaining({
					message: expect.stringContaining('declares a wait that can never resume') as string,
					origin: 'engine',
				}),
			);
			expect(queue.publish).toHaveBeenCalledWith({
				type: 'step:settled',
				executionId: 'exec-1',
				stepId: 'step-a',
			});
		},
	);
});

describe('StepReadyHandler resumes', () => {
	const timeWait: WaitDeclaration = {
		resumeAt: '2099-01-01T00:00:00.000Z',
		outputsAtDeadline: [[{ json: { passed: 'through' } }]],
	};

	it('emits the captured outputs when a deadline resume dispatches the step', async () => {
		const stepStore = makeStepStore({
			status: 'running',
			waitDeclaration: timeWait,
			resumeCause: { kind: 'deadline' },
		});
		const queue = makeQueue();
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		// the node is never run again: the declaration already holds its output,
		// so there is nothing to feed it either
		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.loadGraphStepsByKeys).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			timeWait.outputsAtDeadline,
			null,
		);
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('resumes at a deadline in a worker that has no v1 executor', async () => {
		// The step suspended in a process that had the shim, and the sweep announces
		// the resume for any worker to claim. A deadline resume runs no node code, so
		// looking an executor up here would fail a resume this worker can serve.
		const stepStore = makeStepStore({
			status: 'running',
			waitDeclaration: timeWait,
			resumeCause: { kind: 'deadline' },
		});
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {});

		await handler.handle(event);

		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			timeWait.outputsAtDeadline,
			null,
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('emits the request outputs when a request resume dispatches the step, in a worker with no v1 executor', async () => {
		// The node's resume path already ran where the request arrived, and what
		// it produced is on the row. Nothing runs here, so the worker needs no
		// shim and gathers no inputs.
		const requestOutputs = [[{ json: { approved: true } }]];
		const stepStore = makeStepStore({
			status: 'running',
			waitDeclaration: { resumeBinding: 'execution' },
			resumeCause: { kind: 'request', outputs: requestOutputs },
		});
		const queue = makeQueue();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {});

		await handler.handle(event);

		expect(stepStore.loadGraphStepsByKeys).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith('step-a', 1, requestOutputs, null);
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('fails the step when a deadline resume finds no captured outputs', async () => {
		// The declaration type pairs a deadline with its outputs, so only a write
		// from outside the type system reaches this — but the row is such a write.
		const stepStore = makeStepStore({
			status: 'running',
			waitDeclaration: null,
			resumeCause: { kind: 'deadline' },
		});
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: makeExecutor(),
		});

		await handler.handle(event);

		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({
				message: expect.stringContaining('captured no outputs') as string,
			}),
		);
	});

	it('does not treat a first dispatch as a resume', async () => {
		const stepStore = makeStepStore();
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(executor.execute).toHaveBeenCalledWith(
			expect.not.objectContaining({ resumeRequest: expect.anything() as unknown }),
		);
	});
});

describe('StepReadyHandler sub-executions', () => {
	const subWorkflowGraph: WorkflowGraph = {
		nodes: [
			{ id: 'trigger', name: 'When Executed by Another Workflow', type: 'trigger' },
			{ id: 'x', name: 'X', type: 'v1-node' },
		],
		edges: [{ from: 'trigger', to: 'x', outputIndex: 0, inputIndex: 0 }],
	};
	const subExecution = {
		executionId: 'exec-sub',
		workflowId: 'wf-sub',
		graph: subWorkflowGraph,
		workflow: { id: 'wf-sub' },
		triggerOutputs: [[{ json: { in: 1 } }]],
		awaited: true,
	};
	const detached = { ...subExecution, awaited: false };
	const subExecutionWait: WaitDeclaration = {
		subExecutionId: 'exec-sub',
	};

	it('suspends the step on the sub-execution before it starts the sub-execution, with the parent link', async () => {
		const order: string[] = [];
		const stepStore = makeStepStore(
			{},
			{
				suspendStep: vi.fn().mockImplementation(async () => {
					order.push('suspend');
					return await Promise.resolve(true);
				}),
			},
		);
		const subExecutionStarter: SubExecutionStarter = {
			start: vi.fn().mockImplementation(async () => {
				order.push('start');
				return await Promise.resolve({ executionId: 'exec-sub' });
			}),
		};
		const queue = makeQueue();
		const executionStore = makeExecutionStore();
		const handler = makeHandler(
			executionStore,
			stepStore,
			queue,
			{ v1StepExecutor: makeExecutor({ subExecution }) },
			undefined,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(stepStore.suspendStep).toHaveBeenCalledWith('step-a', 1, subExecutionWait);
		expect(subExecutionStarter.start).toHaveBeenCalledWith({
			executionId: 'exec-sub',
			workflowId: 'wf-sub',
			graph: subWorkflowGraph,
			workflow: { id: 'wf-sub' },
			triggerOutputs: subExecution.triggerOutputs,
			mode: 'production',
			callerContext: { hostMode: 'trigger' },
			parent: { executionId: 'exec-1', stepId: 'step-a', awaited: true },
		});
		// The sub-execution cannot end before the parent step can be resumed.
		expect(order).toEqual(['suspend', 'start']);
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).toHaveBeenCalledExactlyOnceWith('exec-1');
	});

	it('starts no sub-execution when the step was taken over or its execution ended', async () => {
		const stepStore = makeStepStore({}, { suspendStep: vi.fn().mockResolvedValue(false) });
		const subExecutionStarter = makeSubExecutionStarter();
		const executionStore = makeExecutionStore();
		const handler = makeHandler(
			executionStore,
			stepStore,
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ subExecution }) },
			undefined,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(subExecutionStarter.start).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
	});

	it('announces no step:waiting while the step waits on an awaited sub-execution', async () => {
		// As in v1, the calling node keeps showing as running while its sub-execution runs.
		const publisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ subExecution }) },
			publisher,
		);

		await handler.handle(event);

		expect(publisher.publish).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ type: 'step:started' }),
		);
	});

	it('fails the waiting step and leaves the announcement to the orchestrator when the sub-execution cannot start', async () => {
		const stepStore = makeStepStore();
		const subExecutionStarter: SubExecutionStarter = {
			start: vi.fn().mockRejectedValue(new Error('admittance rejected')),
		};
		const queue = makeQueue();
		const publisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			queue,
			{ v1StepExecutor: makeExecutor({ subExecution }) },
			publisher,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(stepStore.failWaitingStep).toHaveBeenCalledWith(
			'step-a',
			expect.objectContaining({ name: 'Error', message: 'admittance rejected', origin: 'engine' }),
		);
		// The orchestrator announces the failure.
		expect(publisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed' }),
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('starts a detached sub-execution before the step completes, without awaiting it', async () => {
		const order: string[] = [];
		const stepStore = makeStepStore(
			{},
			{
				completeStep: vi.fn().mockImplementation(async () => {
					order.push('complete');
					return await Promise.resolve(true);
				}),
			},
		);
		const subExecutionStarter: SubExecutionStarter = {
			start: vi.fn().mockImplementation(async () => {
				order.push('start');
				return await Promise.resolve({ executionId: 'exec-sub' });
			}),
		};
		const queue = makeQueue();
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			queue,
			{
				v1StepExecutor: makeExecutor({
					subExecution: { ...detached, outputs: [[{ json: { id: 'exec-sub' } }]] },
				}),
			},
			undefined,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { id: 'exec-sub' } }]],
			null,
		);
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(subExecutionStarter.start).toHaveBeenCalledWith(
			expect.objectContaining({
				executionId: 'exec-sub',
				parent: { executionId: 'exec-1', stepId: 'step-a', awaited: false },
			}),
		);
		// The step still runs when the sub-execution starts, so the execution
		// cannot have ended in between.
		expect(order).toEqual(['start', 'complete']);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('passes resolveErrorWorkflowOnFailure of the declaration to the sub-execution start', async () => {
		const subExecutionStarter: SubExecutionStarter = {
			start: vi.fn().mockResolvedValue({ executionId: 'exec-sub' }),
		};
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			makeQueue(),
			{
				v1StepExecutor: makeExecutor({
					subExecution: { ...detached, resolveErrorWorkflowOnFailure: true, outputs: [[]] },
				}),
			},
			undefined,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(subExecutionStarter.start).toHaveBeenCalledWith(
			expect.objectContaining({ executionId: 'exec-sub', resolveErrorWorkflowOnFailure: true }),
		);
	});

	it('records the outputs when the execution ended before a detached sub-execution started', async () => {
		// A sibling failed, or a cancel came, while the node ran: the outputs are
		// still the node's outcome, and an ended execution is owed no sub-execution.
		const stepStore = makeStepStore();
		const subExecutionStarter: SubExecutionStarter = {
			start: vi
				.fn()
				.mockRejectedValue(new InvalidParentLinkError('execution-not-live', 'exec-1 is cancelled')),
		};
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{
				v1StepExecutor: makeExecutor({
					subExecution: { ...detached, outputs: [[{ json: { ok: true } }]] },
				}),
			},
			undefined,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		expect(subExecutionStarter.start).toHaveBeenCalledTimes(1);
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { ok: true } }]],
			null,
		);
	});

	it('fails the step instead of completing it when a detached sub-execution cannot start', async () => {
		const stepStore = makeStepStore();
		const subExecutionStarter: SubExecutionStarter = {
			start: vi.fn().mockRejectedValue(new Error('admittance rejected')),
		};
		const queue = makeQueue();
		const publisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			queue,
			{ v1StepExecutor: makeExecutor({ subExecution: { ...detached, outputs: [[]] } }) },
			publisher,
			undefined,
			undefined,
			subExecutionStarter,
		);

		await handler.handle(event);

		// The node reported an id that will not run, so its outcome does not stand.
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({ name: 'Error', message: 'admittance rejected', origin: 'engine' }),
		);
		// The orchestrator announces the failure.
		expect(publisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed' }),
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('runs the node again with the sub-execution result when a sub-execution resume dispatches the step', async () => {
		const cause = {
			kind: 'subExecution' as const,
			executionId: 'exec-sub',
			status: 'completed' as const,
			result: [{ nodeId: 'x', iteration: 0, outputs: [[{ json: { from: 'sub-execution' } }]] }],
		};
		const stepStore = makeStepStore({ waitDeclaration: subExecutionWait, resumeCause: cause });
		const executor = makeExecutor({ outputs: [[{ json: { shaped: true } }]] });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		// The node runs again, with its inputs and the sub-execution's result.
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({ inputs: [{}], resume: cause }),
		);
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			1,
			[[{ json: { shaped: true } }]],
			null,
		);
	});
});

describe('StepReadyHandler actions', () => {
	const actions: ActionsDeclaration = {
		actions: [
			{ nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 0 }, context: { id: 1 } },
			{ nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 1 }, context: null },
		],
		payload: { messages: ['hi'] },
	};
	const subExecution = {
		executionId: 'exec-sub',
		workflowId: 'wf-sub',
		graph,
		workflow: {},
		triggerOutputs: [[{ json: {} }]],
	};

	function setup(result: unknown, stepStore = makeStepStore()) {
		const executionStore = makeExecutionStore();
		const queue = makeQueue();
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const onStepSuspended = vi.fn();
		const subExecutionStarter = makeSubExecutionStarter();
		const handler = makeHandler(
			executionStore,
			stepStore,
			queue,
			{ v1StepExecutor: { execute: vi.fn().mockResolvedValue(result) } },
			lifecycleEventPublisher,
			noopExecutionResponseSender,
			onStepSuspended,
			subExecutionStarter,
		);
		return {
			handler,
			stepStore,
			executionStore,
			queue,
			lifecycleEventPublisher,
			onStepSuspended,
			subExecutionStarter,
		};
	}

	const failedWith = (message: string) =>
		expect.objectContaining({ message: expect.stringContaining(message) as string });

	it('records the round and announces it when the executor declares actions', async () => {
		const { handler, stepStore, executionStore, queue, lifecycleEventPublisher, onStepSuspended } =
			setup({ actions });

		await handler.handle(event);

		expect(stepStore.recordRound).toHaveBeenCalledExactlyOnceWith('step-a', 1, actions);
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.createSpawnedSteps).not.toHaveBeenCalled();
		expect(vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e)).toEqual([
			expect.objectContaining({ type: 'step:started', stepId: 'step-a' }),
			expect.objectContaining({ type: 'step:round-recorded', stepId: 'step-a', round: 0 }),
		]);
		expect(onStepSuspended).not.toHaveBeenCalled();
		expect(executionStore.refreshLiveStatus).not.toHaveBeenCalled();
		expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'round:recorded',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('publishes round:recorded only after the round write has finished', async () => {
		const order: string[] = [];
		const stepStore = makeStepStore(
			{},
			{
				recordRound: vi.fn(async () => {
					await Promise.resolve();
					order.push('recordRound');
					return 0;
				}),
			},
		);
		const { handler, queue } = setup({ actions }, stepStore);
		vi.mocked(queue.publish).mockImplementation(async () => {
			order.push('publish');
		});

		await handler.handle(event);

		expect(order).toEqual(['recordRound', 'publish']);
	});

	it('announces nothing when the round is not recorded', async () => {
		const stepStore = makeStepStore({}, { recordRound: vi.fn().mockResolvedValue(null) });
		const { handler, queue, lifecycleEventPublisher } = setup({ actions }, stepStore);

		await handler.handle(event);

		expect(vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e.type)).toEqual([
			'step:started',
		]);
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it.each([
		['a wait', { wait: { resumeBinding: 'execution' } }],
		['an awaited sub-execution', { subExecution: { ...subExecution, awaited: true } }],
		[
			'a detached sub-execution',
			{ subExecution: { ...subExecution, awaited: false, outputs: [] } },
		],
	])('fails a step that declared actions before, when it declares %s', async (_, result) => {
		const stepStore = makeStepStore({}, { hasRounds: vi.fn().mockResolvedValue(true) });
		const { handler, subExecutionStarter } = setup(result, stepStore);

		await handler.handle(event);

		expect(stepStore.hasRounds).toHaveBeenCalledWith('step-a');
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(subExecutionStarter.start).not.toHaveBeenCalled();
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			failedWith('after it declared actions'),
		);
		// The engine's own error, so the step never runs again.
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({ origin: 'engine' }),
		);
	});

	it.each([
		[
			'the round write',
			{ recordRound: vi.fn().mockRejectedValue(new Error('db down')) },
			{ actions },
		],
		[
			'the read of its rounds',
			{ hasRounds: vi.fn().mockRejectedValue(new Error('db down')) },
			{ wait: { resumeBinding: 'execution' } },
		],
	])(
		'propagates a store error from %s and does not fail the step',
		async (_, overrides, result) => {
			const { handler, stepStore, queue } = setup(result, makeStepStore({}, overrides));

			await expect(handler.handle(event)).rejects.toThrow('db down');

			expect(stepStore.failStep).not.toHaveBeenCalled();
			expect(queue.publish).not.toHaveBeenCalled();
		},
	);

	it('completes a step whose result has outputs and other keys set to undefined', async () => {
		const { handler, stepStore } = setup({ outputs: [[]], wait: undefined, actions: undefined });

		await handler.handle(event);

		expect(stepStore.completeStep).toHaveBeenCalledWith('step-a', 1, [[]], null);
	});
});

describe('StepReadyHandler continuations', () => {
	const roundResume = {
		status: 'running',
		waitDeclaration: { round: 1 },
		resumeCause: { kind: 'round', round: 1 },
	} as const;
	const toolA: ActionDeclaration = {
		nodeId: 'tool-a',
		inputs: { kind: 'inputItem', itemIndex: 0 },
		context: { id: 1 },
	};
	const toolB: ActionDeclaration = {
		nodeId: 'tool-b',
		inputs: { kind: 'inputItem', itemIndex: 1 },
		context: null,
	};
	const rounds: NumberedRoundRecord[] = [
		{ round: 0, actions: [toolA, toolB], payload: { messages: ['hi'] } },
		{ round: 1, actions: [], payload: 'second' },
	];
	const failed = { name: 'Error', message: 'tool broke' };
	// In reverse order, so the test does not depend on the order of the rows.
	const outcomes: SpawnedStepOutcome[] = [
		{ round: 0, position: 1, status: 'failed', outputs: null, error: failed },
		{ round: 0, position: 0, status: 'completed', outputs: [[{ json: { a: 1 } }]], error: null },
	];

	it('runs the node again with its inputs and every earlier round, each action with its outcome in declared order, when a round resume dispatches the step', async () => {
		const stepStore = makeStepStore(roundResume, {
			loadRounds: vi.fn().mockResolvedValue(rounds),
			loadSpawnedStepOutcomes: vi.fn().mockResolvedValue(outcomes),
		});
		const executor = makeExecutor({ outputs: [[{ json: { done: true } }]] });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(stepStore.loadRounds).toHaveBeenCalledExactlyOnceWith('step-a');
		expect(stepStore.loadSpawnedStepOutcomes).toHaveBeenCalledExactlyOnceWith('step-a');
		expect(executor.execute).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				inputs: [{}],
				continuation: [
					{
						payload: { messages: ['hi'] },
						actions: [
							{ ...toolA, outcome: { status: 'completed', outputs: [[{ json: { a: 1 } }]] } },
							{ ...toolB, outcome: { status: 'failed', error: failed } },
						],
					},
					{ payload: 'second', actions: [] },
				],
			}),
		);
		expect(vi.mocked(executor.execute).mock.calls[0][0]).not.toHaveProperty('resume');
	});

	const withOutcomes = (...rows: SpawnedStepOutcome[]) => ({
		loadSpawnedStepOutcomes: vi.fn().mockResolvedValue(rows),
	});

	it.each<[string, Partial<StepStore>, string]>([
		[
			'the step has no row of the round it resumes on',
			{ loadRounds: vi.fn().mockResolvedValue(rounds.slice(0, 1)) },
			'step step-a of node "A" continues after round 1, but has 1 rounds',
		],
		[
			'the step has a round after the one it resumes on',
			{ loadRounds: vi.fn().mockResolvedValue([...rounds, { ...rounds[1], round: 2 }]) },
			'step step-a of node "A" continues after round 1, but has 3 rounds',
		],
		[
			'an action of the round is not an action declaration',
			{
				loadRounds: vi
					.fn()
					.mockResolvedValue([{ ...rounds[0], actions: [toolA, { nodeId: 'tool-b' }] }, rounds[1]]),
			},
			'step step-a of node "A" continues with action 1 of round 0, which is of an unknown shape',
		],
		[
			'a completed spawned step has no outputs',
			withOutcomes(outcomes[0], { ...outcomes[1], outputs: null }),
			'step step-a of node "A" continues with action 0 of round 0, which is completed but has no outputs',
		],
		[
			'a failed spawned step has no error',
			withOutcomes({ ...outcomes[0], error: null }, outcomes[1]),
			'step step-a of node "A" continues with action 1 of round 0, which is failed but has no error',
		],
		[
			'a spawned step of the round is missing',
			withOutcomes(outcomes[1]),
			'step step-a of node "A" continues with action 1 of round 0, which has no spawned step',
		],
		[
			'a spawned step of the round has not settled',
			withOutcomes({ ...outcomes[0], status: 'running', error: null }, outcomes[1]),
			'step step-a of node "A" continues with action 1 of round 0, which is running, not settled',
		],
		[
			'the store read fails',
			{ loadSpawnedStepOutcomes: vi.fn().mockRejectedValue(new Error('connection lost')) },
			'connection lost',
		],
	])('throws, running nothing and recording nothing, when %s', async (_, overrides, message) => {
		const stepStore = makeStepStore(roundResume, {
			loadRounds: vi.fn().mockResolvedValue(rounds),
			loadSpawnedStepOutcomes: vi.fn().mockResolvedValue(outcomes),
			...overrides,
		});
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await expect(handler.handle(event)).rejects.toThrow(message);

		expect(executor.execute).not.toHaveBeenCalled();
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
	});
});

describe('StepReadyHandler spawned steps', () => {
	const spawnedEvent = { type: 'step:ready', executionId: 'exec-1', stepId: 'step-s' } as const;
	const spawnedStep: Partial<StepRecord> = {
		id: 'step-s',
		nodeId: 'b',
		iteration: 2,
		kind: 'spawned',
		declaringStepId: 'step-a',
		round: 0,
		position: 1,
	};
	const declaringStep = { ...stepRow('a', 'running'), iteration: 2 };
	const triggerItems = [{ json: { n: 0 } }, { json: { n: 1 } }];
	const triggerRow = { ...stepRow('trigger', 'completed', [triggerItems]), iteration: 2 };
	const actionContext = { call: { id: 'call-2', args: { q: [2] } }, itemIndex: 1 };
	const round: RoundRecord = {
		actions: [
			{ nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 0 }, context: null },
			{ nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 1 }, context: actionContext },
		],
		payload: { messages: ['hi'] },
	};
	const triggerSource = (offset: number) => ({
		nodeId: 'trigger',
		outputIndex: 0,
		iteration: 2,
		offset,
		itemCount: 1,
	});

	function setup(
		{
			step = spawnedStep,
			actions = round.actions,
			executor = makeExecutor(),
			executionGraph = graph,
			steps = [declaringStep],
			predecessors = [triggerRow],
		}: {
			step?: Partial<StepRecord>;
			/** The actions of the round, or `null` when the round does not exist. */
			actions?: RoundRecord['actions'] | null;
			executor?: IStepExecutor | null;
			executionGraph?: WorkflowGraph;
			/** The rows `loadStep` finds, besides the spawned step. */
			steps?: StepRecord[];
			/** The rows `loadGraphStepsByKeys` finds. */
			predecessors?: StepRecord[];
		} = {},
		storeOverrides: Partial<StepStore> = {},
	) {
		const loadAction = vi.fn(
			async (_stepId: string, _round: number, position: number) => actions?.at(position) ?? null,
		);
		const stepStore = makeStepStore(step, {
			loadAction,
			loadStep: vi.fn(async (id: string) => {
				const found = steps.find((row) => row.id === id);
				if (!found) throw new Error(`no step ${id}`);
				return found;
			}),
			loadGraphStepsByKeys: vi
				.fn()
				.mockResolvedValue(Object.fromEntries(predecessors.map((row) => [stepKeyId(row), row]))),
			...storeOverrides,
		});
		const queue = makeQueue();
		const handler = makeHandler(
			makeExecutionStore({ graph: executionGraph }),
			stepStore,
			queue,
			executor ? { v1StepExecutor: executor } : {},
		);
		return { handler, stepStore, queue, executor };
	}

	it('runs the target node with the referenced input item of its declaring step at the loop pass of that step, the source of that item, the declaring node and the context of its action, and reports the outcome', async () => {
		const { handler, stepStore, queue, executor } = setup();

		await handler.handle(spawnedEvent);

		expect(stepStore.loadAction).toHaveBeenCalledExactlyOnceWith('step-a', 0, 1);
		expect(stepStore.loadStep).toHaveBeenCalledExactlyOnceWith('step-a');
		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledExactlyOnceWith('exec-1', [
			{ nodeId: 'trigger', iteration: 2 },
		]);
		expect(executor?.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				node: { id: 'b', name: 'B', type: 'v1-node' },
				inputs: [[{ json: { n: 1 } }]],
				inputSources: [[triggerSource(1)]],
				context: expect.objectContaining({
					stepId: 'step-s',
					iteration: 2,
					declaringNodeId: 'a',
					actionContext,
				}) as unknown,
			}),
		);
		expect(stepStore.completeStep).toHaveBeenCalledExactlyOnceWith(
			'step-s',
			1,
			[[{ json: { ok: true } }]],
			null,
		);
		expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-s',
		});
	});

	it('names the second predecessor as the source when the referenced item came through the second edge into the slot', async () => {
		const twoEdges: WorkflowGraph = {
			nodes: [{ id: 'c', name: 'C', type: 'v1-node' }, ...graph.nodes],
			edges: [{ from: 'c', to: 'a', outputIndex: 0, inputIndex: 0 }, ...graph.edges],
		};
		const cRow = { ...stepRow('c', 'completed', [[{ json: { c: 0 } }]]), iteration: 2 };
		const { handler, executor } = setup({
			executionGraph: twoEdges,
			predecessors: [cRow, triggerRow],
			actions: [
				round.actions[0],
				{
					nodeId: 'b',
					inputs: { kind: 'inputItem', itemIndex: 2 },
					context: actionContext,
				},
			],
		});

		await handler.handle(spawnedEvent);

		expect(executor?.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { n: 1 } }]],
				inputSources: [[triggerSource(1)]],
			}),
		);
	});

	// TODO: CET-1304. A nested tool gets the outer agent's item, without the arguments of the outer tool call.
	it('resolves the reference through the action of a declaring step that is a spawned step', async () => {
		const nested = {
			...stepRow('b', 'running'),
			id: 'step-n',
			iteration: 2,
			kind: 'spawned',
			declaringStepId: 'step-a',
			round: 0,
			position: 1,
		} as const;
		const loadAction = vi.fn(async (stepId: string) =>
			stepId === 'step-n' ? round.actions[0] : round.actions[1],
		);
		const { handler, executor } = setup(
			{ step: { ...spawnedStep, declaringStepId: 'step-n' }, steps: [nested, declaringStep] },
			{ loadAction },
		);

		await handler.handle(spawnedEvent);

		expect(loadAction).toHaveBeenCalledWith('step-n', 0, 1);
		expect(loadAction).toHaveBeenCalledWith('step-a', 0, 1);
		expect(executor?.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { n: 1 } }]],
				inputSources: [[triggerSource(1)]],
				context: expect.objectContaining({
					declaringNodeId: 'b',
					actionContext: null,
				}) as unknown,
			}),
		);
	});

	it('runs the target node with a null action context when its action has no context key', async () => {
		const { handler, executor } = setup({
			actions: [round.actions[0], { nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 0 } }],
		});

		await handler.handle(spawnedEvent);

		expect(executor?.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { n: 0 } }]],
				context: expect.objectContaining({
					declaringNodeId: 'a',
					actionContext: null,
				}) as unknown,
			}),
		);
	});

	it('records the error and reports the outcome when the node throws', async () => {
		const executor: IStepExecutor = { execute: vi.fn().mockRejectedValue(new Error('boom')) };
		const { handler, stepStore, queue } = setup({ executor });

		await handler.handle(spawnedEvent);

		expect(stepStore.failStep).toHaveBeenCalledExactlyOnceWith(
			'step-s',
			1,
			expect.objectContaining({ message: 'boom' }),
		);
		expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-s',
		});
	});

	it('suspends the step when the node declares a wait', async () => {
		const wait = { resumeBinding: 'execution' } as const;
		const { handler, stepStore, queue } = setup({ executor: makeExecutor({ wait }) });

		await handler.handle(spawnedEvent);

		expect(stepStore.suspendStep).toHaveBeenCalledExactlyOnceWith('step-s', 1, wait);
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('runs the node again with the inputs and context of its action and the sub-execution result when a sub-execution resume dispatches the step', async () => {
		const cause = {
			kind: 'subExecution' as const,
			executionId: 'exec-sub',
			status: 'completed' as const,
			result: [{ nodeId: 'x', iteration: 0, outputs: [[{ json: { from: 'sub-execution' } }]] }],
		};
		const { handler, stepStore, executor } = setup({
			step: { ...spawnedStep, waitDeclaration: { subExecutionId: 'exec-sub' }, resumeCause: cause },
		});

		await handler.handle(spawnedEvent);

		expect(executor?.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { n: 1 } }]],
				context: expect.objectContaining({ declaringNodeId: 'a', actionContext }) as unknown,
				resume: cause,
			}),
		);
		expect(stepStore.completeStep).toHaveBeenCalledExactlyOnceWith(
			'step-s',
			1,
			[[{ json: { ok: true } }]],
			null,
		);
	});

	it.each<[string, Parameters<typeof setup>[0], string]>([
		['its round does not exist', { actions: null }, 'reads an action that does not exist'],
		[
			'its action does not exist',
			{ step: { ...spawnedStep, position: 2 } },
			'reads an action that does not exist',
		],
		[
			'the inputs of its action are of an unknown kind',
			{
				actions: [round.actions[0], { nodeId: 'b', inputs: { kind: 'unknown', itemIndex: 1 } }],
			},
			'reads an action of an unknown shape',
		],
		...[-1, 1.5, null].map((itemIndex): [string, Parameters<typeof setup>[0], string] => [
			`the item index of its input is ${JSON.stringify(itemIndex)}`,
			{
				actions: [round.actions[0], { nodeId: 'b', inputs: { kind: 'inputItem', itemIndex } }],
			},
			'reads an action of an unknown shape',
		]),
		[
			'its action names no node',
			{ actions: [round.actions[0], { inputs: { kind: 'inputItem', itemIndex: 1 } }] },
			'reads an action of an unknown shape',
		],
		[
			'the input slot of the declaring step is not a list',
			{ predecessors: [{ ...triggerRow, outputs: [{ json: { n: 0 } }] }] },
			'reads input item 1, which the declaring step does not have',
		],
		[
			'the input slot of the declaring step has no such item',
			{ predecessors: [{ ...triggerRow, outputs: [[{ json: { n: 0 } }]] }] },
			'reads input item 1, which the declaring step does not have',
		],
		[
			'its target node is not in the graph',
			{ step: { ...spawnedStep, nodeId: 'ghost' } },
			'which is absent from the execution graph',
		],
		[
			'no executor is configured for its node',
			{ executor: null },
			'no executor configured for v1-node steps',
		],
		[
			'its target node is a batch node',
			{
				executionGraph: {
					...graph,
					nodes: graph.nodes.map((n) => (n.id === 'b' ? { ...n, type: 'batch' } : n)),
				},
			},
			'spawned step step-s of node "B" runs a batch node, which is not supported',
		],
	])('claims the step but throws, recording nothing, when %s', async (_, options, message) => {
		const { handler, stepStore, queue } = setup(options);

		await expect(handler.handle(spawnedEvent)).rejects.toThrow(message);

		expect(stepStore.claimStep).toHaveBeenCalledWith('step-s');
		expect(stepStore.completeStep).not.toHaveBeenCalled();
		expect(stepStore.failStep).not.toHaveBeenCalled();
		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});
});

describe('StepReadyHandler lifecycle events', () => {
	const stepFields = {
		executionId: 'exec-1',
		stepId: 'step-a',
		nodeId: 'a',
		nodeName: 'A',
		iteration: 0,
		at: expect.any(String) as string,
	};

	it('announces the start and the outcome of a step it ran', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const outputs = [[{ json: { ok: true } }]];
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ outputs }) },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledTimes(2);
		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(1, {
			type: 'step:started',
			...stepFields,
		});
		// outputs ride along, so a consumer needs no read to render them
		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(2, {
			type: 'step:completed',
			...stepFields,
			outputs,
		});
	});

	const roundOfActions: ActionsDeclaration = {
		actions: [{ nodeId: 'b', inputs: { kind: 'inputItem', itemIndex: 0 }, context: null }],
		payload: {},
	};

	it.each([
		['step:completed', { outputs: [[{ json: { ok: true } }]] }, { attempt: 2, round: 3 }],
		['step:completed', { outputs: [[{ json: { ok: true } }]] }, undefined],
		['step:round-recorded', { actions: roundOfActions }, { attempt: 2, round: 0 }],
		['step:round-recorded', { actions: roundOfActions }, undefined],
	])('points %s to the journal round of the run %#', async (type, result, journalRef) => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const stepJournalStore: StepJournalStore = {
			appendEntries: vi.fn().mockResolvedValue(journalRef ?? null),
		};
		const executor: IStepExecutor = {
			execute: vi.fn(async ({ appendToJournal }) => {
				await appendToJournal(journalRef ? [{ call: 1 }] : []);
				return result;
			}),
		};
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({ attempt: 2 }),
			makeQueue(),
			{ v1StepExecutor: executor },
			lifecycleEventPublisher,
			noopExecutionResponseSender,
			undefined,
			makeSubExecutionStarter(),
			stepJournalStore,
		);

		await handler.handle(event);

		const announced = vi
			.mocked(lifecycleEventPublisher.publish)
			.mock.calls.map(([e]) => e)
			.find((e) => e.type === type);
		expect(announced).toBeDefined();
		expect(announced && 'journalRef' in announced ? announced.journalRef : undefined).toEqual(
			journalRef,
		);
	});

	it('points step:waiting to the journal round of the run', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const stepJournalStore: StepJournalStore = {
			appendEntries: vi.fn().mockResolvedValue({ attempt: 2, round: 1 }),
		};
		const executor: IStepExecutor = {
			execute: vi.fn(async ({ appendToJournal }) => {
				await appendToJournal([{ call: 1 }]);
				const wait: WaitDeclaration = { resumeBinding: 'execution' };
				return { wait };
			}),
		};
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({ attempt: 2 }),
			makeQueue(),
			{ v1StepExecutor: executor },
			lifecycleEventPublisher,
			noopExecutionResponseSender,
			undefined,
			makeSubExecutionStarter(),
			stepJournalStore,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledWith({
			type: 'step:waiting',
			...stepFields,
			journalRef: { attempt: 2, round: 1 },
		});
	});

	it('names the declaring step and the round on the events of a spawned step, and its action on the start', async () => {
		const publisher = makeLifecycleEventPublisher();
		const stepStore = makeStepStore(
			{
				id: 'step-s',
				nodeId: 'b',
				iteration: 0,
				kind: 'spawned',
				declaringStepId: 'step-a',
				round: 2,
				position: 0,
			},
			{
				loadAction: vi.fn().mockResolvedValue({
					nodeId: 'b',
					inputs: { kind: 'inputItem', itemIndex: 0 },
					context: { call: 'call-1' },
				}),
				loadStep: vi.fn().mockResolvedValue(stepRow('a', 'running')),
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('trigger')]: stepRow('trigger', 'completed', [[{ json: {} }]]),
				}),
			},
		);
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: makeExecutor() },
			publisher,
		);

		await handler.handle({ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s' });

		const announced = vi.mocked(publisher.publish).mock.calls.map(([e]) => e);
		expect(announced.map((e) => e.type)).toEqual(['step:started', 'step:completed']);
		for (const e of announced) {
			expect(e).toMatchObject({ stepId: 'step-s', spawnedBy: { stepId: 'step-a' } });
		}
		expect(announced[0]).toHaveProperty('actionContext', { call: 'call-1' });
		expect(announced[1]).not.toHaveProperty('actionContext');
	});

	it('announces the start with the time before the inputs load', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00.000Z') });
		try {
			const publisher = makeLifecycleEventPublisher();
			const stepStore = makeStepStore(
				{},
				{
					loadGraphStepsByKeys: vi.fn().mockImplementation(async () => {
						vi.setSystemTime(new Date('2026-12-22T10:00:05.000Z'));
						return await Promise.resolve({
							[at('trigger')]: stepRow('trigger', 'completed', [{}]),
						});
					}),
				},
			);
			const handler = makeHandler(
				makeExecutionStore(),
				stepStore,
				makeQueue(),
				{ v1StepExecutor: makeExecutor() },
				publisher,
			);

			await handler.handle(event);

			expect(vi.mocked(publisher.publish).mock.calls.map(([e]) => [e.type, e.at])).toEqual([
				['step:started', '2026-12-22T10:00:00.000Z'],
				['step:completed', '2026-12-22T10:00:05.000Z'],
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each<[ResumeCause | null, WaitDeclaration | null, boolean]>([
		[null, null, true],
		[{ kind: 'deadline' }, { resumeAt: '2099-01-01T00:00:00.000Z', outputsAtDeadline: [[]] }, true],
		[{ kind: 'request', outputs: [[]] }, { resumeBinding: 'execution' }, true],
		[{ kind: 'round', round: 0 }, { round: 0 }, false],
		[
			{ kind: 'subExecution', executionId: 'exec-sub', status: 'completed', result: [] },
			{ subExecutionId: 'exec-sub' },
			false,
		],
	])('announces step:started when %o ends the wait %o: %s', async (cause, wait, announced) => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const stepStore = makeStepStore(
			{ resumeCause: cause, waitDeclaration: wait },
			{
				loadRounds: vi.fn().mockResolvedValue([{ round: 0, actions: [], payload: {} }]),
			},
		);
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: makeExecutor() },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		const types = vi.mocked(lifecycleEventPublisher.publish).mock.calls.map(([e]) => e.type);
		expect(types).toEqual(announced ? ['step:started', 'step:completed'] : ['step:completed']);
	});

	it('leaves step:failed to the orchestrator when the executor throws', async () => {
		// The orchestrator announces the failure when it handles the settled step.
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const queue = makeQueue();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			queue,
			{ v1StepExecutor: { execute: vi.fn().mockRejectedValue(new Error('boom')) } },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ type: 'step:started' }),
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('leaves the failure of a spawned step to the orchestrator too', async () => {
		const publisher = makeLifecycleEventPublisher();
		const stepStore = makeStepStore(
			{
				id: 'step-s',
				nodeId: 'b',
				iteration: 0,
				kind: 'spawned',
				declaringStepId: 'step-a',
				round: 0,
				position: 0,
			},
			{
				loadAction: vi.fn().mockResolvedValue({
					nodeId: 'b',
					inputs: { kind: 'inputItem', itemIndex: 0 },
					context: null,
				}),
				loadStep: vi.fn().mockResolvedValue(stepRow('a', 'running')),
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('trigger')]: stepRow('trigger', 'completed', [[{ json: {} }]]),
				}),
			},
		);
		const handler = makeHandler(
			makeExecutionStore(),
			stepStore,
			makeQueue(),
			{ v1StepExecutor: { execute: vi.fn().mockRejectedValue(new Error('boom')) } },
			publisher,
		);

		await handler.handle({ type: 'step:ready', executionId: 'exec-1', stepId: 'step-s' });

		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-s',
			expect.anything(),
			expect.objectContaining({ message: 'boom' }),
		);
		expect(publisher.publish).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: 'step:failed' }),
		);
	});

	it('announces the outcome before the settled event', async () => {
		// Announcing after the settled event could invert causal order.
		const order: string[] = [];
		const lifecycleEventPublisher: LifecycleEventPublisher = {
			publish: vi.fn((event: LifecycleEvent) => {
				order.push(event.type);
			}),
			stop: vi.fn(),
		};
		const queue = fakeWorkQueuePublisher<OrchestrationMessage>();
		queue.publish.mockImplementation(async (message) => {
			order.push(`queue:${message.type}`);
			await Promise.resolve();
		});
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			queue,
			{ v1StepExecutor: makeExecutor() },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(order).toEqual(['step:started', 'step:completed', 'queue:step:settled']);
	});

	it('announces step:waiting and no outcome when the step suspends on a wait', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore(),
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ wait: { resumeBinding: 'execution' } }) },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledTimes(2);
		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(1, {
			type: 'step:started',
			...stepFields,
		});
		expect(lifecycleEventPublisher.publish).toHaveBeenNthCalledWith(2, {
			type: 'step:waiting',
			...stepFields,
		});
	});

	const awaitedSubExecution = {
		executionId: 'exec-sub',
		workflowId: 'wf-sub',
		graph: { nodes: [], edges: [] },
		workflow: {},
		triggerOutputs: [],
		awaited: true,
	};

	it.each([
		['a wait', { wait: { resumeBinding: 'execution' } }, ['step:started', 'step:waiting'], true],
		['an awaited sub-execution', { subExecution: awaitedSubExecution }, ['step:started'], false],
	])(
		'announces execution:waiting last when the step suspends on %s and the refresh changed the status to waiting',
		async (_name, result, stepEventTypes, awaitsRequest) => {
			const wait: ExecutionWaitSummary = {
				at: new Date('2026-11-24T10:00:00.000Z'),
				awaitsRequest,
				lastDeadline: null,
			};
			const executionStore = makeExecutionStore();
			vi.mocked(executionStore.refreshLiveStatus).mockResolvedValue(wait);
			const lifecycleEventPublisher = makeLifecycleEventPublisher();
			const handler = makeHandler(
				executionStore,
				makeStepStore(),
				makeQueue(),
				{ v1StepExecutor: makeExecutor(result) },
				lifecycleEventPublisher,
			);

			await handler.handle(event);

			const published = vi.mocked(lifecycleEventPublisher.publish).mock.calls;
			expect(published.map(([update]) => update.type)).toEqual([
				...stepEventTypes,
				'execution:waiting',
			]);
			expect(lifecycleEventPublisher.publish).toHaveBeenLastCalledWith({
				type: 'execution:waiting',
				executionId: 'exec-1',
				workflowId: 'wf-1',
				at: '2026-11-24T10:00:00.000Z',
				awaitsRequest,
			});
		},
	);

	it('announces no step:waiting for a suspension it did not record', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({}, { suspendStep: vi.fn().mockResolvedValue(false) }),
			makeQueue(),
			{ v1StepExecutor: makeExecutor({ wait: { resumeBinding: 'execution' } }) },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:started',
			...stepFields,
		});
	});

	it('announces nothing when the step cannot be claimed', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({}, { claimStep: vi.fn().mockResolvedValue(null) }),
			makeQueue(),
			{ v1StepExecutor: makeExecutor() },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	it('announces no outcome it did not record', async () => {
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore(),
			makeStepStore({}, { completeStep: vi.fn().mockResolvedValue(false) }),
			makeQueue(),
			{ v1StepExecutor: makeExecutor() },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'step:started',
			...stepFields,
		});
	});

	it('announces nothing for a step its execution no longer wants', async () => {
		// The step never runs, so it never started as far as a consumer is concerned.
		const lifecycleEventPublisher = makeLifecycleEventPublisher();
		const handler = makeHandler(
			makeExecutionStore({ status: 'cancelled' }),
			makeStepStore(),
			makeQueue(),
			{ v1StepExecutor: makeExecutor() },
			lifecycleEventPublisher,
		);

		await handler.handle(event);

		expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
	});

	describe('when the caller does not subscribe to lifecycle events', () => {
		const unsubscribed = [
			['is missing', { lifecycleEventSubscription: undefined }],
			['is null', { lifecycleEventSubscription: null }],
			['is none', { lifecycleEventSubscription: { kind: 'none' as const } }],
		] as const;

		it.each(unsubscribed)(
			'announces neither the start nor the completion when the subscription %s',
			async (_name, overrides) => {
				const lifecycleEventPublisher = makeLifecycleEventPublisher();
				const queue = makeQueue();
				const handler = makeHandler(
					makeExecutionStore(overrides),
					makeStepStore(),
					queue,
					{ v1StepExecutor: makeExecutor() },
					lifecycleEventPublisher,
				);

				await handler.handle(event);

				expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
				// The step still settles.
				expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
					type: 'step:settled',
					executionId: 'exec-1',
					stepId: 'step-a',
				});
			},
		);

		it.each(unsubscribed)(
			'announces no failure when the subscription %s',
			async (_name, overrides) => {
				const lifecycleEventPublisher = makeLifecycleEventPublisher();
				const queue = makeQueue();
				const handler = makeHandler(
					makeExecutionStore(overrides),
					makeStepStore(),
					queue,
					{ v1StepExecutor: { execute: vi.fn().mockRejectedValue(new Error('boom')) } },
					lifecycleEventPublisher,
				);

				await handler.handle(event);

				expect(lifecycleEventPublisher.publish).not.toHaveBeenCalled();
				expect(queue.publish).toHaveBeenCalledOnce();
			},
		);
	});
});

describe('StepReadyHandler over loop iterations', () => {
	/**
	 * ┌───────┐    ┌───┐ o0    ┌───┐
	 * │trigger├───►│   ├──────►│ d │
	 * └───────┘    │ B │       └───┘
	 *              │   │ o1    ┌───┐
	 *              │   ├──────►│ x │
	 *              └─▲─┘       └─┬─┘
	 *                └──(back)───┘
	 */
	const loopGraph: WorkflowGraph = {
		nodes: [
			{ id: 'trigger', name: 'T', type: 'trigger' },
			{ id: 'B', name: 'B', type: 'batch' },
			{ id: 'x', name: 'X', type: 'v1-node' },
			{ id: 'd', name: 'D', type: 'v1-node' },
		],
		edges: [
			{ from: 'trigger', to: 'B', outputIndex: 0, inputIndex: 0 },
			{ from: 'B', to: 'x', outputIndex: 1, inputIndex: 0 },
			{ from: 'x', to: 'B', outputIndex: 0, inputIndex: 0, isBackEdge: true },
			{ from: 'B', to: 'd', outputIndex: 0, inputIndex: 0 },
		],
	};

	/** A loop's latest row as the store returns it: filled slots, no payloads. */
	function tipAt(iteration: number, filledOutputSlots: boolean[]): StepSummary {
		return {
			id: `step-B-${iteration}`,
			nodeId: 'B',
			iteration,
			status: 'completed',
			filledOutputSlots,
		};
	}

	function rowAt(nodeId: string, iteration: number, outputs: StepRecord['outputs']): StepRecord {
		return {
			id: `step-${nodeId}-${iteration}`,
			executionId: 'exec-1',
			nodeId,
			iteration,
			kind: 'graph',
			status: 'completed',
			outputs,
			outputSources: null,
			waitDeclaration: null,
			resumeCause: null,
			attempt: 1,
		};
	}

	it('reads the body input from the batch row at the same iteration', async () => {
		const executor = makeExecutor();
		const stepStore = makeStepStore(
			{ id: 'step-x-2', nodeId: 'x', iteration: 2 },
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[stepKeyId({ nodeId: 'B', iteration: 2 })]: rowAt('B', 2, [null, [{ json: { i: 2 } }]]),
				}),
			},
		);
		const handler = makeHandler(makeExecutionStore({ graph: loopGraph }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-x-2' });

		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'B', iteration: 2 },
		]);
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({ inputs: [[{ json: { i: 2 } }]] }),
		);
	});

	it('reads the batch node from the entry edge at iteration 0 and the return edge after it', () => {
		const loops = deriveLoops(loopGraph);
		const intoB = loopGraph.edges.filter((edge) => edge.to === 'B');

		const readsAt = (iteration: number) =>
			resolveInputReads(
				intoB,
				loops,
				{ id: `step-B-${iteration}`, nodeId: 'B', iteration },
				new Map(),
			).map(({ edge, key }) => ({ from: edge.from, key }));

		expect(readsAt(0)).toEqual([{ from: 'trigger', key: { nodeId: 'trigger', iteration: 0 } }]);
		expect(readsAt(1)).toEqual([{ from: 'x', key: { nodeId: 'x', iteration: 0 } }]);
	});

	it('reads what follows the loop from the terminal row, whatever iteration that is', async () => {
		const executor = makeExecutor();
		const stepStore = makeStepStore(
			{ id: 'step-d-0', nodeId: 'd', iteration: 0 },
			{
				loadLatestGraphStepSummaries: vi.fn().mockResolvedValue({ B: tipAt(4, [true, false]) }),
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[stepKeyId({ nodeId: 'B', iteration: 4 })]: rowAt('B', 4, [
						[{ json: { done: true } }],
						null,
					]),
				}),
			},
		);
		const handler = makeHandler(makeExecutionStore({ graph: loopGraph }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await handler.handle({ ...event, stepId: 'step-d-0' });

		expect(stepStore.loadGraphStepsByKeys).toHaveBeenCalledWith('exec-1', [
			{ nodeId: 'B', iteration: 4 },
		]);
		expect(executor.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				inputs: [[{ json: { done: true } }]],
				inputSources: [[expect.objectContaining({ nodeId: 'B', iteration: 4 })]],
			}),
		);
	});

	it('throws, running nothing, when the loop it reads across has not ended', async () => {
		const executor = makeExecutor();
		const stepStore = makeStepStore(
			{ id: 'step-d-0', nodeId: 'd', iteration: 0 },
			{ loadLatestGraphStepSummaries: vi.fn().mockResolvedValue({ B: tipAt(4, [false, true]) }) },
		);
		const handler = makeHandler(makeExecutionStore({ graph: loopGraph }), stepStore, makeQueue(), {
			v1StepExecutor: executor,
		});

		await expect(handler.handle({ ...event, stepId: 'step-d-0' })).rejects.toThrow(
			/across a loop that has not ended/,
		);
		expect(executor.execute).not.toHaveBeenCalled();
	});
});

describe('StepReadyHandler retries', () => {
	it('runs the node again, on fresh inputs, when the deadline of a retry wait dispatches the step', async () => {
		const stepStore = makeStepStore(
			{
				waitDeclaration: { resumeAt: '2020-01-01T00:00:00.000Z', retry: true },
				resumeCause: { kind: 'deadline' },
				attempt: 2,
			},
			{
				loadGraphStepsByKeys: vi.fn().mockResolvedValue({
					[at('trigger')]: stepRow('trigger', 'completed', [{ fresh: true }]),
				}),
			},
		);
		const queue = makeQueue();
		const executor = makeExecutor();
		const handler = makeHandler(makeExecutionStore(), stepStore, queue, {
			v1StepExecutor: executor,
		});

		await handler.handle(event);

		expect(executor.execute).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ inputs: [{ fresh: true }] }),
		);
		expect(stepStore.completeStep).toHaveBeenCalledWith(
			'step-a',
			2,
			[[{ json: { ok: true } }]],
			null,
		);
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'step:settled',
			executionId: 'exec-1',
			stepId: 'step-a',
		});
	});

	it('fails the step when the executor itself declares a retry wait', async () => {
		const stepStore = makeStepStore();
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: makeExecutor({
				wait: { resumeAt: '2099-01-01T00:00:00.000Z', retry: true },
			}),
		});

		await handler.handle(event);

		expect(stepStore.suspendStep).not.toHaveBeenCalled();
		// The engine's own error, so the step never runs again.
		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			expect.objectContaining({
				message: expect.stringContaining('retry wait') as string,
				origin: 'engine',
			}),
		);
	});

	it.each([
		['throws', false, {}],
		['returns outputs as a failure', true, { returnedOutputs: true }],
	])('records the outputs to continue with when the executor %s', async (_, returned, marker) => {
		const outputs: StepSlots = [[{ json: { passed: 'through' } }]];
		const stepStore = makeStepStore();
		const failure = attachContinueOutputs(new Error('boom'), outputs, { returned });
		const handler = makeHandler(makeExecutionStore(), stepStore, makeQueue(), {
			v1StepExecutor: { execute: vi.fn().mockRejectedValue(failure) },
		});

		await handler.handle(event);

		expect(stepStore.failStep).toHaveBeenCalledWith(
			'step-a',
			1,
			returned
				? expect.objectContaining({ message: 'boom', ...marker })
				: expect.not.objectContaining({ returnedOutputs: true }),
			outputs,
		);
	});
});
