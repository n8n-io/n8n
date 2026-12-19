import { describe, expect, it, vi } from 'vitest';

import { AdmittanceRejectedError, type AdmittanceService } from '../../admittance';
import { GraphValidationError, type WorkflowGraph } from '../../graph';
import type { OrchestrationMessage, WorkQueuePublisher } from '../../queue';
import {
	ExecutionNotFoundError,
	ParentExecutionEndedError,
	type ExecutionStore,
} from '../execution-store';
import type {
	ExecutionStatus,
	SeededSteps,
	StepStatus,
	WorkflowDocument,
} from '../execution.types';
import { StartExecutionService, type InvalidParentLinkReason } from '../start-execution.service';
import { StepNotFoundError, type StepRecord, type StepStore } from '../step-store';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

const sampleGraph: WorkflowGraph = {
	nodes: [{ id: 'trigger', name: 'Manual Trigger', type: 'trigger', config: {} }],
	edges: [],
};

const sampleWorkflow: WorkflowDocument = {
	id: 'wf-1',
	name: 'Sample',
	nodes: [{ name: 'Manual Trigger' }],
	connections: {},
};

function makeQueue(): WorkQueuePublisher<OrchestrationMessage> {
	return fakeWorkQueuePublisher();
}

function makeStore(overrides: Partial<ExecutionStore> = {}): ExecutionStore {
	return {
		createExecution: vi.fn().mockResolvedValue({ errorExecutionAlreadyExists: false }),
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

/** Only `loadStep` is reachable from a start, and only for a parent link. */
function makeStepStore(loadStep = vi.fn()): StepStore {
	return { loadStep } as unknown as StepStore;
}

function parentRows(executionStatus: ExecutionStatus, stepStatus: StepStatus) {
	const step = { id: 'step-1', executionId: 'exec-parent', status: stepStatus } as StepRecord;
	return {
		store: makeStore({ loadExecutionStatus: vi.fn().mockResolvedValue(executionStatus) }),
		stepStore: makeStepStore(vi.fn().mockResolvedValue(step)),
	};
}

describe('StartExecutionService', () => {
	it('admits, persists a queued execution under the caller-minted id, publishes execution:enqueued', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const queue = makeQueue();
		const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

		const result = await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			triggerOutputs: [[{ json: { hello: 'world' } }]],
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'trigger' },
		});

		expect(result.executionId).toBe('exec-id-1');
		expect(admittance.evaluate).toHaveBeenCalledWith({ workflowId: 'wf-1' });
		expect(store.createExecution).toHaveBeenCalledWith({
			id: 'exec-id-1',
			workflowId: 'wf-1',
			status: 'queued',
			mode: 'production',
			graph: { ...sampleGraph, seeded: [] },
			workflow: sampleWorkflow,
			triggerOutputs: [[{ json: { hello: 'world' } }]],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			parent: null,
			errorSource: null,
			resolveErrorWorkflowOnFailure: false,
			deadline: null,
		});
		expect(queue.publish).toHaveBeenCalledWith({
			type: 'execution:enqueued',
			executionId: 'exec-id-1',
		});
	});

	describe('error source', () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const errorSource = { executionId: 'failed-exec', workflowId: 'wf-failed' };
		const request = {
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'error-exec',
			callerContext: { hostMode: 'error' },
			errorSource,
			resolveErrorWorkflowOnFailure: true,
		};

		it('stores the link and resolveErrorWorkflowOnFailure, and publishes the start', async () => {
			const store = makeStore({
				loadExecutionStatus: vi.fn().mockResolvedValue('failed'),
				createExecution: vi.fn().mockResolvedValue({ errorExecutionAlreadyExists: false }),
			});
			const queue = makeQueue();
			const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

			const result = await service.start(request);

			expect(result).toEqual({ executionId: 'error-exec' });
			expect(store.loadExecutionStatus).toHaveBeenCalledWith('failed-exec');
			expect(store.createExecution).toHaveBeenCalledWith(
				expect.objectContaining({ errorSource, resolveErrorWorkflowOnFailure: true, parent: null }),
			);
			expect(queue.publish).toHaveBeenCalledWith({
				type: 'execution:enqueued',
				executionId: 'error-exec',
			});
		});

		it('publishes nothing when the source already has an error execution', async () => {
			const store = makeStore({
				loadExecutionStatus: vi.fn().mockResolvedValue('failed'),
				createExecution: vi.fn().mockResolvedValue({ errorExecutionAlreadyExists: true }),
			});
			const queue = makeQueue();
			const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

			const result = await service.start(request);

			expect(result).toEqual({ executionId: 'error-exec', errorExecutionAlreadyExists: true });
			expect(queue.publish).not.toHaveBeenCalled();
		});

		it('rejects a missing source without persisting', async () => {
			const store = makeStore({
				loadExecutionStatus: vi.fn().mockRejectedValue(new ExecutionNotFoundError('failed-exec')),
			});
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

			await expect(service.start(request)).rejects.toThrow(ExecutionNotFoundError);
			expect(store.createExecution).not.toHaveBeenCalled();
		});

		it.each(['queued', 'running', 'waiting', 'completed', 'cancelled'] as const)(
			'rejects a source that is %s without persisting',
			async (status) => {
				const store = makeStore({ loadExecutionStatus: vi.fn().mockResolvedValue(status) });
				const queue = makeQueue();
				const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

				await expect(service.start(request)).rejects.toThrow(
					`Execution failed-exec is ${status}, so it cannot be the source of an error execution`,
				);
				expect(store.createExecution).not.toHaveBeenCalled();
				expect(queue.publish).not.toHaveBeenCalled();
			},
		);

		it('rejects a request with both a parent link and an error source', async () => {
			const store = makeStore();
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

			await expect(
				service.start({
					...request,
					parent: { executionId: 'parent-exec', stepId: 'step-1', awaited: true },
				}),
			).rejects.toThrow('both a parent link and an error source');
			expect(store.createExecution).not.toHaveBeenCalled();
		});

		it('defaults resolveErrorWorkflowOnFailure to false', async () => {
			const store = makeStore();
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

			await service.start({
				workflowId: 'wf-1',
				graph: sampleGraph,
				workflow: sampleWorkflow,
				executionId: 'exec-id-1',
				callerContext: { hostMode: 'trigger' },
			});

			expect(store.createExecution).toHaveBeenCalledWith(
				expect.objectContaining({ errorSource: null, resolveErrorWorkflowOnFailure: false }),
			);
		});
	});

	describe('parent link', () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const base = {
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'trigger' as const },
		};

		it.each([
			{
				name: 'a waiting step that awaits it',
				awaited: true,
				executionStatus: 'waiting' as const,
				stepStatus: 'waiting' as const,
			},
			{
				name: 'a running step that does not',
				awaited: false,
				executionStatus: 'running' as const,
				stepStatus: 'running' as const,
			},
		])('stores the link to $name', async ({ awaited, executionStatus, stepStatus }) => {
			const { store, stepStore } = parentRows(executionStatus, stepStatus);
			const service = new StartExecutionService(admittance, store, stepStore, makeQueue());
			const parent = { executionId: 'exec-parent', stepId: 'step-1', awaited };

			await service.start({ ...base, parent });

			expect(store.loadExecutionStatus).toHaveBeenCalledWith('exec-parent');
			expect(store.loadExecution).not.toHaveBeenCalled();
			expect(stepStore.loadStep).toHaveBeenCalledWith('step-1');
			expect(store.createExecution).toHaveBeenCalledWith(expect.objectContaining({ parent }));
		});

		it('refuses the link when the parent ended before the row was written', async () => {
			// Live at the check, ended by the time the store holds the row.
			const { store, stepStore } = parentRows('running', 'waiting');
			store.createExecution = vi
				.fn()
				.mockRejectedValue(new ParentExecutionEndedError('exec-parent', 'cancelled'));
			const queue = makeQueue();
			const service = new StartExecutionService(admittance, store, stepStore, queue);
			const parent = { executionId: 'exec-parent', stepId: 'step-1', awaited: true };

			await expect(service.start({ ...base, parent })).rejects.toMatchObject({
				name: 'InvalidParentLinkError',
				reason: 'execution-not-live',
			});
			expect(queue.publish).not.toHaveBeenCalled();
		});

		it.each([
			{
				name: 'the parent execution has ended',
				executionStatus: 'completed',
				stepStatus: 'waiting',
				reason: 'execution-not-live',
			},
			{
				name: 'the parent execution has not started',
				executionStatus: 'queued',
				stepStatus: 'waiting',
				reason: 'execution-not-live',
			},
			{
				name: 'an awaiting step is not waiting',
				executionStatus: 'running',
				stepStatus: 'running',
				reason: 'step-not-waiting',
			},
			{
				name: 'a non-awaiting step has already settled',
				executionStatus: 'running',
				stepStatus: 'completed',
				awaited: false,
				reason: 'step-not-running',
			},
		] as Array<{
			name: string;
			executionStatus: ExecutionStatus;
			stepStatus: StepStatus;
			awaited?: boolean;
			reason: InvalidParentLinkReason;
		}>)(
			'rejects the link without persisting when $name',
			async ({ executionStatus, stepStatus, awaited = true, reason }) => {
				const { store, stepStore } = parentRows(executionStatus, stepStatus);
				const queue = makeQueue();
				const service = new StartExecutionService(admittance, store, stepStore, queue);

				await expect(
					service.start({
						...base,
						parent: { executionId: 'exec-parent', stepId: 'step-1', awaited },
					}),
				).rejects.toMatchObject({ name: 'InvalidParentLinkError', reason });
				expect(store.createExecution).not.toHaveBeenCalled();
				expect(queue.publish).not.toHaveBeenCalled();
			},
		);

		it('rejects a step of another execution', async () => {
			const { store } = parentRows('running', 'waiting');
			const stepStore = makeStepStore(
				vi.fn().mockResolvedValue({ id: 'step-1', executionId: 'exec-other', status: 'waiting' }),
			);
			const service = new StartExecutionService(admittance, store, stepStore, makeQueue());

			await expect(
				service.start({
					...base,
					parent: { executionId: 'exec-parent', stepId: 'step-1', awaited: true },
				}),
			).rejects.toThrow(
				'Invalid parent link (step-of-another-execution): step step-1 belongs to execution exec-other, not exec-parent',
			);
		});

		it.each([
			{
				name: 'parent execution',
				error: new ExecutionNotFoundError('exec-parent'),
				reason: 'execution-not-found',
			},
			{ name: 'parent step', error: new StepNotFoundError('step-1'), reason: 'step-not-found' },
		])('rejects the link when the $name does not exist', async ({ error, reason }) => {
			const { store, stepStore } = parentRows('running', 'waiting');
			if (error instanceof ExecutionNotFoundError) {
				vi.mocked(store.loadExecutionStatus).mockRejectedValue(error);
			} else {
				vi.mocked(stepStore.loadStep).mockRejectedValue(error);
			}
			const service = new StartExecutionService(admittance, store, stepStore, makeQueue());

			await expect(
				service.start({
					...base,
					parent: { executionId: 'exec-parent', stepId: 'step-1', awaited: true },
				}),
			).rejects.toMatchObject({ name: 'InvalidParentLinkError', reason });
			expect(store.createExecution).not.toHaveBeenCalled();
		});

		it('rethrows a lookup failure that is not a missing row', async () => {
			const failure = new Error('connection lost');
			const { store, stepStore } = parentRows('running', 'waiting');
			vi.mocked(stepStore.loadStep).mockRejectedValue(failure);
			const service = new StartExecutionService(admittance, store, stepStore, makeQueue());

			await expect(
				service.start({
					...base,
					parent: { executionId: 'exec-parent', stepId: 'step-1', awaited: true },
				}),
			).rejects.toBe(failure);
		});
	});

	it('stores the caller context as given', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());
		const callerContext = { userId: 'user-1', projectId: 'project-1', hostMode: 'webhook' };

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext,
		});

		expect(store.createExecution).toHaveBeenCalledWith(expect.objectContaining({ callerContext }));
	});

	it('stores the response expectation as given', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'webhook' },
			responseExpectation: { kind: 'runEnd' },
		});

		expect(store.createExecution).toHaveBeenCalledWith(
			expect.objectContaining({ responseExpectation: { kind: 'runEnd' } }),
		);
	});

	it('stores the lifecycle event subscription as given', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'manual' },
			lifecycleEventSubscription: { kind: 'all' },
		});

		expect(store.createExecution).toHaveBeenCalledWith(
			expect.objectContaining({ lifecycleEventSubscription: { kind: 'all' } }),
		);
	});

	it('stores no lifecycle event subscription when the caller sends none', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'trigger' },
		});

		const [record] = vi.mocked(store.createExecution).mock.calls[0];
		expect(record.lifecycleEventSubscription).toBeUndefined();
	});

	it('defaults mode to production, triggerOutputs to null and the expectation to none', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const queue = makeQueue();
		const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'trigger' },
		});

		expect(store.createExecution).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: 'production',
				triggerOutputs: null,
				responseExpectation: { kind: 'none' },
			}),
		);
	});

	it('passes the graph to the validator', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const validateGraph = vi.fn();
		const service = new StartExecutionService(
			admittance,
			makeStore(),
			makeStepStore(),
			makeQueue(),
			validateGraph,
		);

		await service.start({
			workflowId: 'wf-1',
			graph: sampleGraph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'trigger' },
		});

		expect(validateGraph).toHaveBeenCalledExactlyOnceWith(sampleGraph);
	});

	it('aborts without persisting or publishing when the validator rejects the graph', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const store = makeStore();
		const queue = makeQueue();
		const rejection = new GraphValidationError('nope');
		const validateGraph = vi.fn().mockImplementation(() => {
			throw rejection;
		});
		const service = new StartExecutionService(
			admittance,
			store,
			makeStepStore(),
			queue,
			validateGraph,
		);

		await expect(
			service.start({
				workflowId: 'wf-1',
				graph: sampleGraph,
				workflow: sampleWorkflow,
				executionId: 'exec-id-1',
				callerContext: { hostMode: 'trigger' },
			}),
		).rejects.toBe(rejection);

		expect(store.createExecution).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	it('throws AdmittanceRejectedError without persisting or publishing when admittance rejects', async () => {
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: false, reason: 'queue-full' }),
		};
		const store = makeStore();
		const queue = makeQueue();
		const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

		await expect(
			service.start({
				workflowId: 'wf-1',
				graph: sampleGraph,
				workflow: sampleWorkflow,
				executionId: 'exec-id-1',
				callerContext: { hostMode: 'trigger' },
			}),
		).rejects.toBeInstanceOf(AdmittanceRejectedError);

		expect(store.createExecution).not.toHaveBeenCalled();
		expect(queue.publish).not.toHaveBeenCalled();
	});

	describe('seeded steps', () => {
		// The trigger reaches neither `island`, which has no edges, nor `stray` and `stray-end`.
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Manual Trigger', type: 'trigger', config: {} },
				{ id: 'a', name: 'A', type: 'v1-node', config: {} },
				{ id: 'b', name: 'B', type: 'v1-node', config: {} },
				{ id: 'island', name: 'Island', type: 'v1-node', config: {} },
				{ id: 'stray', name: 'Stray', type: 'v1-node', config: {} },
				{ id: 'stray-end', name: 'Stray End', type: 'v1-node', config: {} },
			],
			edges: [
				{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'stray', to: 'stray-end', outputIndex: 0, inputIndex: 0 },
			],
		};
		const admittance: AdmittanceService = {
			evaluate: vi.fn().mockResolvedValue({ accept: true }),
		};
		const base = {
			workflowId: 'wf-1',
			graph,
			workflow: sampleWorkflow,
			executionId: 'exec-id-1',
			callerContext: { hostMode: 'manual' },
		};

		it('persists the seeded steps with the execution', async () => {
			const store = makeStore();
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());
			const seededSteps = { a: [[[{ json: { from: 'earlier' } }]]] };

			await service.start({ ...base, seededSteps });

			// Stored beside the row, with the node marked in the graph so a
			// settlement knows to record it rather than run it.
			expect(store.createExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					graph: { ...graph, seeded: ['a'] },
				}),
			);
			expect(store.createExecution).toHaveBeenCalledWith(expect.objectContaining({ seededSteps }));
		});

		it('persists a seed for a node without edges, which the trigger does not reach', async () => {
			const store = makeStore();
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());
			const seededSteps = { island: [[[{ json: { seeded: true } }]]] };

			await service.start({ ...base, seededSteps });

			expect(store.createExecution).toHaveBeenCalledWith(
				expect.objectContaining({ graph: { ...graph, seeded: ['island'] }, seededSteps }),
			);
		});

		it.each([
			{ name: 'a node that is not in the graph', nodeId: 'ghost', reason: /not in the graph/ },
			{
				name: 'a node with edges the trigger does not reach',
				nodeId: 'stray',
				reason: /Seeded step names node "Stray", which the trigger does not reach/,
			},
			{
				name: 'a node with only incoming edges the trigger does not reach',
				nodeId: 'stray-end',
				reason: /Seeded step names node "Stray End", which the trigger does not reach/,
			},
			{ name: 'the trigger', nodeId: 'trigger', reason: /The trigger cannot be seeded/ },
		])('rejects seeding $name without persisting or publishing', async ({ nodeId, reason }) => {
			const store = makeStore();
			const queue = makeQueue();
			const service = new StartExecutionService(admittance, store, makeStepStore(), queue);

			const start = service.start({ ...base, seededSteps: { [nodeId]: [[]] } });

			await expect(start).rejects.toThrow(GraphValidationError);
			await expect(start).rejects.toThrow(reason);
			expect(store.createExecution).not.toHaveBeenCalled();
			expect(queue.publish).not.toHaveBeenCalled();
		});

		it.each([
			{ name: 'no passes', nodeId: 'a', passes: [], reason: /no passes/ },
			{
				name: 'two passes',
				nodeId: 'a',
				passes: [[], []],
				reason: /Node "A" is seeded with 2 passes/,
			},
			{
				name: 'two passes, on a node without edges',
				nodeId: 'island',
				passes: [[], []],
				reason: /Node "Island" is seeded with 2 passes/,
			},
		])('rejects a node outside any loop seeded with $name', async ({ nodeId, passes, reason }) => {
			const store = makeStore();
			const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

			await expect(service.start({ ...base, seededSteps: { [nodeId]: passes } })).rejects.toThrow(
				reason,
			);
			expect(store.createExecution).not.toHaveBeenCalled();
		});

		describe('inside a loop', () => {
			// trigger -> loop(batch) -> x -> loop (back-edge); loop's done slot -> d
			const loopGraph: WorkflowGraph = {
				nodes: [
					{ id: 'trigger', name: 'Manual Trigger', type: 'trigger', config: {} },
					{ id: 'loop', name: 'Loop', type: 'batch', config: { batchSize: 1 } },
					{ id: 'x', name: 'X', type: 'v1-node', config: {} },
					{ id: 'd', name: 'D', type: 'v1-node', config: {} },
				],
				edges: [
					{ from: 'trigger', to: 'loop', outputIndex: 0, inputIndex: 0 },
					{ from: 'loop', to: 'x', outputIndex: 1, inputIndex: 0 },
					{ from: 'x', to: 'loop', outputIndex: 0, inputIndex: 0, isBackEdge: true },
					{ from: 'loop', to: 'd', outputIndex: 0, inputIndex: 0 },
				],
			};
			/** A batch node pass that fills its loop slot. */
			const looping = (pass: number) => [null, [{ json: { pass } }]];
			/** The batch node's last pass: the done slot fires instead. */
			const done = [[{ json: { done: true } }], null];
			const member = (pass: number) => [[{ json: { pass } }]];

			it('accepts a loop seeded whole: the batch node on every pass and the members on all but the last', async () => {
				const store = makeStore();
				const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());
				const seededSteps = { loop: [looping(0), looping(1), done], x: [member(0), member(1)] };

				await service.start({ ...base, graph: loopGraph, seededSteps });

				expect(store.createExecution).toHaveBeenCalledWith(
					expect.objectContaining({ seededSteps }),
				);
			});

			const rejected: Array<{ name: string; seededSteps: SeededSteps; reason: RegExp }> = [
				{
					name: 'a member without its batch node',
					seededSteps: { x: [member(0)] },
					reason: /batch node of its loop, is not/,
				},
				{
					name: 'a member with fewer passes than the batch node',
					seededSteps: { loop: [looping(0), looping(1), done], x: [member(0)] },
					reason: /seeded for 1 passes .* which has 2/,
				},
				{
					name: 'a member with a pass for the last iteration',
					seededSteps: { loop: [looping(0), done], x: [member(0), member(1)] },
					reason: /seeded for 2 passes .* which has 1/,
				},
				{
					name: 'a batch node whose last pass still fills its loop slot',
					seededSteps: { loop: [looping(0), looping(1)], x: [member(0), member(1)] },
					reason: /has not ended/,
				},
				{
					name: 'a batch node that ended the loop before its last seeded pass',
					seededSteps: { loop: [done, done], x: [member(0)] },
					reason: /the loop ended there/,
				},
			];

			it.each(rejected)('rejects $name', async ({ seededSteps, reason }) => {
				const store = makeStore();
				const service = new StartExecutionService(admittance, store, makeStepStore(), makeQueue());

				await expect(service.start({ ...base, graph: loopGraph, seededSteps })).rejects.toThrow(
					reason,
				);
				expect(store.createExecution).not.toHaveBeenCalled();
			});
		});
	});
});
